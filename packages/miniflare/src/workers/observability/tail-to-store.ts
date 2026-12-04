/**
 * Converts one invocation's workerd tail events into the spans and logs the
 * store keeps. Open spans and streaming attributes remain in this invocation's
 * handler. Each completed snapshot is submitted to the collector-wide bounded
 * persistence batch as soon as the span closes.
 *
 * There is no OpenTelemetry layer in between. Following the OTLP format would only
 * matter for sending traces to a real backend, but here the same process both
 * produces and reads them. So we keep just the attribute names the Workers
 * Observability UI expects (`faas.trigger`, `http.request.method`,
 * `cloudflare.outcome`, `cpu_time_ms`, …) and skip the SDK and wire format. The
 * URLs and headers belong to the developer, so nothing is redacted.
 */
import { InvocationUsage } from "./usage";
import type { LogInput, SpanInput, TailSource } from "./trace-types";
import type { BatchStore, TraceWriter, TraceWriterOwner } from "./trace-writer";

/** A tail event's `timestamp` is a `Date` (or ms number); normalise to epoch ms. */
function toMs(timestamp: Date | number): number {
	return typeof timestamp === "number" ? timestamp : timestamp.getTime();
}

/**
 * The span context for an event. For `onset` / `spanOpen` the new span's id is on
 * the event; `spanContext.spanId` is then its parent. For every other event the
 * `spanContext` already points at the span the event acts on.
 */
function ids(event: TailStream.TailEvent<TailStream.EventType>): {
	traceId: string;
	spanId?: string;
	parentId?: string;
} {
	if (event.event.type === "onset" || event.event.type === "spanOpen") {
		return {
			traceId: event.spanContext.traceId,
			spanId: event.event.spanId,
			parentId: event.spanContext.spanId,
		};
	}
	return {
		traceId: event.spanContext.traceId,
		spanId: event.spanContext.spanId,
	};
}

/** Friendly `kind` for the UI: root span from its trigger, children from name. */
function friendlyKind(faasTrigger: string | undefined, name: string): string {
	if (faasTrigger) {
		switch (faasTrigger) {
			case "http":
				return "http";
			case "timer":
				return "scheduled";
			case "pubsub":
				return "queue";
			case "email":
				return "email";
			case "jsrpc":
				return "jsrpc";
			case "websocket":
				return "websocket";
			case "trace":
				return "trace";
			default:
				return "worker";
		}
	}
	const n = name.toLowerCase();
	if (n.includes("kv")) {
		return "kv";
	}
	if (n.includes("d1")) {
		return "d1";
	}
	if (n.includes("r2")) {
		return "r2";
	}
	if (n.includes("queue")) {
		return "queue";
	}
	if (n.includes("durable") || n.includes("do_")) {
		return "do";
	}
	if (n.includes("cache")) {
		return "cache";
	}
	if (n.includes("fetch")) {
		return "fetch";
	}
	return "span";
}

/** Root-span name + attributes derived from the onset trigger info. */
function describeTrigger(info: TailStream.Onset["info"]): {
	name: string;
	attributes: Record<string, unknown>;
} {
	switch (info.type) {
		case "fetch":
			return {
				name: info.method,
				attributes: {
					"faas.trigger": "http",
					"http.request.method": info.method,
					"url.full": info.url,
				},
			};
		case "jsrpc":
			return { name: "jsrpc", attributes: { "faas.trigger": "jsrpc" } };
		case "scheduled":
			return {
				name: "scheduled",
				attributes: { "faas.trigger": "timer", "faas.cron": info.cron },
			};
		case "alarm":
			return { name: "alarm", attributes: { "faas.trigger": "timer" } };
		case "queue":
			return {
				name: "queue",
				attributes: {
					"faas.trigger": "pubsub",
					"cloudflare.queue.name": info.queueName,
				},
			};
		case "email":
			return {
				name: "email",
				attributes: {
					"faas.trigger": "email",
					"cloudflare.email.to": info.rcptTo,
				},
			};
		case "trace":
			return { name: "trace", attributes: { "faas.trigger": "trace" } };
		case "hibernatableWebSocket":
			return {
				name: "hibernatableWebSocket",
				attributes: { "faas.trigger": "websocket" },
			};
		default:
			return { name: info.type, attributes: { "faas.trigger": "other" } };
	}
}

/**
 * Every `EventOutcome` other than "ok" is a failure (canceled, exception,
 * exceededCpu, exceededWallTime, internalError, …). Matching on "not ok" keeps
 * capture in step with the read side (`SPAN_IS_ERROR` uses `outcome != 'ok'`) and
 * covers any future outcomes without another allowlist to maintain.
 */
function isErrorOutcome(outcome: TailStream.EventOutcome): boolean {
	return outcome !== "ok";
}

/**
 * Per-span bookkeeping kept between events so we can compute a duration and fold
 * in error info when the span closes. The full row, including streamed
 * attributes, remains invocation-local until then.
 */
interface PendingSpan {
	traceId: string;
	startMs: number;
	name: string | null;
	outcome: string | null;
	error: string | null;
	errored: boolean;
	closed: boolean;
}

/**
 * Handles the tail events for a single invocation. The collector-wide writer
 * batches completed rows, bounds pending persistence, and serialises store RPCs.
 */
export class TailToStoreHandler implements TailStream.TailEventHandlerObject {
	#spans = new Map<string, PendingSpan>();
	#rootSpanId: string | null = null;
	#traceId: string | null = null;
	#startMs: number | null = null;
	#invocationBody: string | null = null;
	#rows = new Map<string, SpanInput>();
	#owner: TraceWriterOwner;
	/** Owning worker name, for multi-worker attribution. */
	private readonly worker: string | undefined;
	/** What this invocation did, counted from the same events as its spans. */
	#usage: InvocationUsage | undefined;

	constructor(
		private readonly writer: TraceWriter,
		store: BatchStore,
		onset: TailStream.TailEvent<TailStream.Onset>,
		source: TailSource = {}
	) {
		this.worker = source.worker;
		this.#usage =
			source.countUsage === false ? undefined : new InvocationUsage();
		this.#owner = this.writer.createOwner(store);
		const { traceId, spanId, parentId } = ids(onset);
		this.#usage?.start({
			executionModel: onset.event.executionModel,
			entrypoint: onset.event.entrypoint,
			// A call from another invocation, e.g. over a service binding.
			hasParent: parentId !== undefined,
			info: onset.event.info,
		});
		if (!spanId) {
			return;
		}
		this.#traceId = traceId;
		this.#startMs = toMs(onset.timestamp);

		const { name, attributes: triggerAttributes } = describeTrigger(
			onset.event.info
		);
		// Start from any attributes carried directly on the onset (not guaranteed
		// to arrive later via the `attributes` callback), then let the canonical
		// trigger-derived keys (`faas.trigger`, `http.request.method`, …) win since
		// the UI keys off those.
		const attributes: Record<string, unknown> = {};
		// `attributes` is typed as required but isn't always populated on the onset
		// in local dev (events come through a cf-to-otel shim), so guard the loop.
		for (const attr of onset.event.attributes ?? []) {
			attributes[attr.name] = normalizeAttr(attr.value);
		}
		Object.assign(attributes, triggerAttributes);
		if (onset.invocationId) {
			attributes["faas.invocation_id"] = onset.invocationId;
		}
		// Invocation-log body: for fetch, method + URL (mirrors the prod Logs view);
		// otherwise the trigger name.
		this.#invocationBody =
			onset.event.info.type === "fetch"
				? `${onset.event.info.method} ${onset.event.info.url}`
				: name;
		const pending: PendingSpan = {
			traceId,
			startMs: this.#startMs,
			name,
			outcome: null,
			error: null,
			errored: false,
			closed: false,
		};
		this.#spans.set(spanId, pending);
		this.#open({
			traceId,
			spanId,
			// A sub-invocation (e.g. downstream of a service binding) carries the
			// caller's span as its parent, so it nests into one distributed trace;
			// a true top-level invocation has no inherited parent (→ null root).
			parentId: parentId ?? null,
			service: this.worker ?? null,
			name,
			kind: friendlyKind(attributes["faas.trigger"] as string, name),
			startMs: this.#startMs,
			durationMs: null,
			outcome: null,
			error: null,
			attributes,
		});
		this.#rootSpanId = spanId;
	}

	spanOpen(event: TailStream.TailEvent<TailStream.SpanOpen>) {
		const { traceId, spanId, parentId } = ids(event);
		if (!spanId) {
			return;
		}
		const startMs = toMs(event.timestamp);
		const pending: PendingSpan = {
			traceId,
			startMs,
			name: event.event.name,
			outcome: null,
			error: null,
			errored: false,
			closed: false,
		};
		this.#spans.set(spanId, pending);
		this.#open({
			traceId,
			spanId,
			parentId: parentId ?? null,
			service: this.worker ?? null,
			name: event.event.name,
			kind: friendlyKind(undefined, event.event.name),
			startMs,
			durationMs: null,
			outcome: null,
			error: null,
			attributes: null,
		});
	}

	spanClose(event: TailStream.TailEvent<TailStream.SpanClose>) {
		const { traceId, spanId } = ids(event);
		const pending = spanId ? this.#spans.get(spanId) : undefined;
		if (spanId && pending) {
			// Count the binding call from everything the span carried.
			if (pending.name !== null) {
				this.#usage?.span(
					pending.name,
					this.#rows.get(rowKey(traceId, spanId))?.attributes ?? {}
				);
			}
			// A span can close with a failure outcome (exception, exceededCpu, …).
			// Fold it in so the span isn't recorded as "ok". A preceding exception
			// event already set a richer outcome/error, so don't overwrite that.
			if (isErrorOutcome(event.event.outcome)) {
				pending.errored = true;
				pending.outcome ??= event.event.outcome;
			}
			this.#close(traceId, spanId, pending, toMs(event.timestamp), null);
		}
	}

	attributes(event: TailStream.TailEvent<TailStream.Attributes>) {
		const { traceId, spanId } = ids(event);
		if (!spanId || !this.#spans.has(spanId)) {
			return;
		}
		const attrs: Record<string, unknown> = {};
		for (const attr of event.event.info) {
			attrs[attr.name] = normalizeAttr(attr.value);
		}
		if (Object.keys(attrs).length > 0) {
			this.#merge(traceId, spanId, attrs);
		}
	}

	return(event: TailStream.TailEvent<TailStream.Return>) {
		const { traceId, spanId } = ids(event);
		const pending = spanId ? this.#spans.get(spanId) : undefined;
		if (spanId && pending && event.event.info?.type === "fetch") {
			this.#merge(traceId, spanId, {
				"http.response.status_code": event.event.info.statusCode,
			});
		}
	}

	log(event: TailStream.TailEvent<TailStream.Log>) {
		const { traceId, spanId } = ids(event);
		// `console.log` surfaces as level "log"; fold into "info" so the stored set
		// stays {debug, info, warn, error}.
		const level = event.event.level === "log" ? "info" : event.event.level;
		this.#append({
			traceId,
			spanId: spanId ?? null,
			tsMs: toMs(event.timestamp),
			level,
			message: serialize(event.event.message),
			operation: null,
		});
	}

	exception(event: TailStream.TailEvent<TailStream.Exception>) {
		const { traceId, spanId } = ids(event);
		const pending = spanId ? this.#spans.get(spanId) : undefined;
		const type = event.event.name || "Error";
		const message = event.event.message ?? "";
		const head = `${type}: ${message}`;
		const text = event.event.stack ? `${head}\n${event.event.stack}` : head;
		if (pending) {
			// Recorded on the span so it lands as `error`/outcome when it closes.
			pending.errored = true;
			pending.outcome = "error";
			pending.error = head;
		}
		// Surface exceptions as error-level logs too, so failures show in the Logs
		// view even when the worker never called console.error.
		this.#append({
			traceId,
			spanId: spanId ?? null,
			tsMs: toMs(event.timestamp),
			level: "error",
			message: serialize(text),
			operation: pending?.name ?? null,
		});
	}

	async outcome(event: TailStream.TailEvent<TailStream.Outcome>) {
		// Counted first: the invocation log appended below starts a store write,
		// which then carries the usage too.
		if (this.#usage !== undefined) {
			this.#usage.end({
				cpuTimeMs: event.event.cpuTime,
				wallTimeMs: event.event.wallTime,
			});
			this.writer.addUsage(this.#owner, this.worker ?? "", this.#usage.usage);
		}

		const endMs = toMs(event.timestamp);
		const traceId = this.#traceId ?? event.spanContext.traceId;
		const root = this.#rootSpanId
			? this.#spans.get(this.#rootSpanId)
			: undefined;
		let rootAccepted = false;
		if (root && this.#rootSpanId) {
			if (isErrorOutcome(event.event.outcome)) {
				root.errored = true;
			}
			root.outcome = event.event.outcome;
			// The root closes with the invocation: fold in the final outcome and
			// resource attributes at the same time.
			rootAccepted = this.#close(traceId, this.#rootSpanId, root, endMs, {
				"cloudflare.outcome": event.event.outcome,
				cpu_time_ms: event.event.cpuTime,
				wall_time_ms: event.event.wallTime,
			});
		}

		// Close any span left open (error/bug) so it still shows in the waterfall.
		for (const [spanId, pending] of this.#spans) {
			if (!pending.closed) {
				this.#close(pending.traceId, spanId, pending, endMs, null);
			}
		}

		// One synthetic invocation log so silent workers still appear.
		if (this.#rootSpanId && this.#invocationBody !== null) {
			this.#append({
				traceId,
				spanId: rootAccepted ? this.#rootSpanId : null,
				tsMs: this.#startMs ?? endMs,
				level: root?.errored ? "error" : "info",
				message: serialize(this.#invocationBody),
				operation: null,
			});
		}

		await this.writer.drain(this.#owner);
	}

	#open(input: SpanInput): void {
		const key = rowKey(input.traceId, input.spanId);
		this.#rows.set(key, input);
	}

	/** Fold attributes into a buffered row, so merging costs no round-trip. */
	#merge(traceId: string, spanId: string, attributes: Record<string, unknown>) {
		const key = rowKey(traceId, spanId);
		const row = this.#rows.get(key);
		if (!row) {
			return;
		}
		row.attributes = { ...(row.attributes ?? {}), ...attributes };
	}

	#append(log: LogInput) {
		this.writer.enqueueLog(this.#owner, log);
	}

	/** Finish a span, setting its duration and outcome and adding any final
	 * attributes. Runs at most once per span (guarded by `closed`). */
	#close(
		traceId: string,
		spanId: string,
		pending: PendingSpan,
		endMs: number,
		attributes: Record<string, unknown> | null
	): boolean {
		if (pending.closed) {
			return true;
		}
		pending.closed = true;
		const key = rowKey(traceId, spanId);
		const row = this.#rows.get(key);
		if (!row) {
			return false;
		}
		row.durationMs = Math.max(0, endMs - pending.startMs);
		row.outcome = pending.outcome ?? (pending.errored ? "error" : "ok");
		row.error = pending.error;
		if (attributes) {
			row.attributes = { ...(row.attributes ?? {}), ...attributes };
		}
		const accepted = this.writer.enqueueCompletedSpan(this.#owner, row);
		this.#rows.delete(key);
		this.#spans.delete(spanId);
		return accepted;
	}
}

function rowKey(traceId: string, spanId: string): string {
	return `${traceId}\u0000${spanId}`;
}

/**
 * Tail attribute values can be bigint (or bigint arrays); `JSON.stringify` throws
 * on those. Downcast to number where safe, else string, so the value survives
 * serialization into the store's `attributes` blob.
 */
function normalizeAttr(value: TailStream.Attribute["value"]): unknown {
	if (Array.isArray(value)) {
		return value.map((v) => (typeof v === "bigint" ? bigintToJson(v) : v));
	}
	return typeof value === "bigint" ? bigintToJson(value) : value;
}

function bigintToJson(value: bigint): number | string {
	return value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
		? Number(value)
		: value.toString();
}

function serialize(value: unknown): string {
	try {
		return JSON.stringify(value ?? "");
	} catch {
		return String(value);
	}
}
