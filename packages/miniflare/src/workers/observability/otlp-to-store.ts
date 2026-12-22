/**
 * Converts the spans and logs workerd exports over OTLP (`tracing.otlp`, with
 * `exportLogs`) into the rows the store keeps. workerd POSTs each traced
 * invocation's spans to the collector's `/v1/traces` and its logs to
 * `/v1/logs`, as OTLP/HTTP protobuf `ExportTraceServiceRequest`s and
 * `ExportLogsServiceRequest`s: one `ResourceSpans` or `ResourceLogs` per
 * service, whose `service.name` resource attribute is the workerd service name.
 *
 * `/v1/logs` carries the invocations' `console` calls. Two kinds of stored log
 * come from the spans instead, because only an invocation's span has what they
 * need: one log per invocation, so that a worker that never logs still shows in
 * the Logs view, and one error log per exception on a span, whether uncaught or
 * recorded with `span.recordException()`. workerd also exports each uncaught
 * exception as a log record; that record is skipped so the exception isn't
 * stored twice.
 *
 * Only the fields workerd sets are decoded, by a small protobuf reader rather
 * than an OpenTelemetry dependency. We keep the attribute names workerd sends,
 * which are the ones the Workers Observability UI expects (`faas.trigger`,
 * `http.request.method`, `cloudflare.outcome`, `cpu_time_ms`, …). The URLs and
 * headers belong to the developer, so nothing is redacted.
 */
import type { LogInput, SpanInput } from "./trace-types";

/**
 * The workerd services whose spans and logs the collector keeps, mapped to the
 * worker name they are attributed to. workerd exports those of every service,
 * including Miniflare's own; the collector drops those of services not listed
 * here.
 */
export type TracedServices = Record<string, string>;

/** The rows decoded from one `/v1/traces` request. */
export interface DecodedTraces {
	spans: SpanInput[];
	/** The invocation and exception logs derived from the spans. */
	logs: LogInput[];
}

/**
 * The spans in `body` that belong to one of `tracedServices`, with the logs
 * derived from them. Spans of other services, such as Miniflare's own Workers,
 * are dropped. A dropped span can be the parent of a kept one: the store keeps
 * such a span as a root (see `TraceStore.persist()`).
 */
export function decodeExportTraceServiceRequest(
	body: Uint8Array,
	tracedServices: TracedServices
): DecodedTraces {
	const decoded: DecodedTraces = { spans: [], logs: [] };
	for (const { service, scopes } of tracedResources(body, tracedServices)) {
		for (const scope of scopes) {
			while (scope.next()) {
				if (scope.field === 2) {
					const { span, logs } = decodeSpan(scope.message(), service);
					decoded.spans.push(span);
					decoded.logs.push(...logs);
				} else {
					scope.skip();
				}
			}
		}
	}
	return decoded;
}

/**
 * The `console` logs in `body` that belong to one of `tracedServices`. Records
 * of uncaught exceptions are skipped: they are stored from the spans (see the
 * file comment).
 */
export function decodeExportLogsServiceRequest(
	body: Uint8Array,
	tracedServices: TracedServices
): LogInput[] {
	const logs: LogInput[] = [];
	for (const { scopes } of tracedResources(body, tracedServices)) {
		for (const scope of scopes) {
			while (scope.next()) {
				if (scope.field === 2) {
					const log = decodeLogRecord(scope.message());
					if (log !== null) {
						logs.push(log);
					}
				} else {
					scope.skip();
				}
			}
		}
	}
	return logs;
}

/**
 * The scopes of each `ResourceSpans` or `ResourceLogs` in `body` whose service is
 * traced, with the worker name its records are attributed to. Both messages
 * have the resource at field 1 and their scopes at field 2, and both kinds of
 * scope have their records at field 2.
 */
function* tracedResources(
	body: Uint8Array,
	tracedServices: TracedServices
): Generator<{ service: string; scopes: Reader[] }> {
	const request = new Reader(body);
	while (request.next()) {
		if (request.field !== 1) {
			request.skip();
			continue;
		}
		const resource = request.message();
		let service: string | undefined;
		const scopes: Reader[] = [];
		while (resource.next()) {
			if (resource.field === 1) {
				const attributes = decodeAttributes(resource.message(), 1);
				const name = attributes["service.name"];
				if (typeof name === "string" && Object.hasOwn(tracedServices, name)) {
					service = tracedServices[name];
				}
			} else if (resource.field === 2) {
				scopes.push(resource.message());
			} else {
				resource.skip();
			}
		}
		if (service !== undefined) {
			yield { service, scopes };
		}
	}
}

const STATUS_CODE_ERROR = 2;

interface SpanException {
	timeNs: bigint;
	/** `Type: message`. */
	head: string;
	/** The head, then the stack trace. */
	text: string;
}

function decodeSpan(
	span: Reader,
	service: string
): { span: SpanInput; logs: LogInput[] } {
	let traceId = "";
	let spanId = "";
	let parentId: string | null = null;
	let name = "";
	let startNs = 0n;
	let endNs = 0n;
	const attributes: Record<string, unknown> = {};
	const exceptions: SpanException[] = [];
	let statusCode = 0;
	let statusMessage = "";
	while (span.next()) {
		switch (span.field) {
			case 1:
				traceId = toHex(span.bytes());
				break;
			case 2:
				spanId = toHex(span.bytes());
				break;
			case 4: {
				const parent = span.bytes();
				parentId = parent.length > 0 ? toHex(parent) : null;
				break;
			}
			case 5:
				name = span.string();
				break;
			case 7:
				startNs = span.fixed64();
				break;
			case 8:
				endNs = span.fixed64();
				break;
			case 9:
				setKeyValue(attributes, span.message());
				break;
			case 11: {
				// Event. An uncaught exception, or one passed to
				// `span.recordException()`, is an `exception` event. The last one
				// describes the span's error if the span failed; recording an
				// exception doesn't fail it.
				const event = span.message();
				let eventName = "";
				let timeNs = 0n;
				const eventAttributes: Record<string, unknown> = {};
				while (event.next()) {
					if (event.field === 1) {
						timeNs = event.fixed64();
					} else if (event.field === 2) {
						eventName = event.string();
					} else if (event.field === 3) {
						setKeyValue(eventAttributes, event.message());
					} else {
						event.skip();
					}
				}
				if (eventName === "exception") {
					exceptions.push({ timeNs, ...describeException(eventAttributes) });
				}
				break;
			}
			case 15: {
				const status = span.message();
				while (status.next()) {
					if (status.field === 2) {
						statusMessage = status.string();
					} else if (status.field === 3) {
						statusCode = Number(status.varint());
					} else {
						status.skip();
					}
				}
				break;
			}
			default:
				span.skip();
		}
	}

	const failed = statusCode === STATUS_CODE_ERROR;
	// The invocation's span carries the invocation's outcome (`exception`,
	// `exceededCpu`, …); any other span is "ok" or "error".
	const invocationOutcome = attributes["cloudflare.outcome"];
	const isInvocation = typeof invocationOutcome === "string";
	const outcome = isInvocation ? invocationOutcome : failed ? "error" : "ok";
	const startMs = nsToMs(startNs);
	// The span's error is its last exception, without the stack.
	const lastException = exceptions.at(-1)?.head;
	const row: SpanInput = {
		traceId,
		spanId,
		parentId,
		service,
		name,
		kind: friendlyKind(attributes["faas.trigger"], name),
		startMs,
		durationMs: Math.max(0, nsToMs(endNs) - startMs),
		outcome,
		error: failed
			? (lastException ?? errorMessage(statusMessage, attributes))
			: null,
		attributes,
	};

	const logs: LogInput[] = exceptions.map(({ timeNs, text }) => ({
		traceId,
		spanId,
		tsMs: nsToMs(timeNs),
		level: "error",
		message: JSON.stringify(text),
		operation: isInvocation ? name : null,
	}));
	if (isInvocation) {
		// One log for the invocation itself, so a worker that never logs still
		// shows in the Logs view. A fetch's says what was requested, as the
		// production Logs view does.
		const method = attributes["http.request.method"];
		const url = attributes["url.full"];
		const body =
			typeof method === "string" && typeof url === "string"
				? `${method} ${url}`
				: name;
		logs.push({
			traceId,
			spanId,
			tsMs: startMs,
			level: outcome !== "ok" || exceptions.length > 0 ? "error" : "info",
			message: JSON.stringify(body),
			operation: null,
		});
	}
	return { span: row, logs };
}

/**
 * How an exception is shown: `Type: message`, and for its log, that line then
 * its stack trace. workerd's stack trace lists only the frames.
 */
function describeException(attributes: Record<string, unknown>): {
	head: string;
	text: string;
} {
	const type = attributes["exception.type"] || "Error";
	const message = attributes["exception.message"] ?? "";
	const head = `${String(type)}: ${String(message)}`;
	const stack = attributes["exception.stacktrace"];
	return {
		head,
		text:
			typeof stack === "string" && stack !== "" ? `${head}\n${stack}` : head,
	};
}

/** OpenTelemetry's severity number ranges, from the logs data model. */
const SEVERITY_INFO = 9;
const SEVERITY_WARN = 13;
const SEVERITY_ERROR = 17;
const STORED_LEVELS = new Set(["debug", "info", "warn", "error"]);

/**
 * One `console` log, or null for a record that isn't stored: an uncaught
 * exception (stored from its span) or a log outside any invocation.
 */
function decodeLogRecord(record: Reader): LogInput | null {
	let timeNs = 0n;
	let observedNs = 0n;
	let severityNumber = 0;
	let severityText = "";
	let body: unknown = null;
	let traceId = "";
	let spanId = "";
	const attributes: Record<string, unknown> = {};
	while (record.next()) {
		switch (record.field) {
			case 1:
				timeNs = record.fixed64();
				break;
			case 2:
				severityNumber = Number(record.varint());
				break;
			case 3:
				severityText = record.string();
				break;
			case 5:
				// workerd encodes the integers in a `console` call's JSON as int64s,
				// but they were JavaScript numbers, so they're stored as numbers.
				body = decodeAnyValue(record.message(), Number);
				break;
			case 6:
				setKeyValue(attributes, record.message());
				break;
			case 9:
				traceId = toHex(record.bytes());
				break;
			case 10:
				spanId = toHex(record.bytes());
				break;
			case 11:
				observedNs = record.fixed64();
				break;
			default:
				record.skip();
		}
	}
	if (traceId === "" || Object.hasOwn(attributes, "exception.type")) {
		return null;
	}
	return {
		traceId,
		spanId: spanId === "" ? null : spanId,
		tsMs: nsToMs(timeNs === 0n ? observedNs : timeNs),
		level: logLevel(severityText, severityNumber),
		// A `console` call's body is the array of its arguments.
		message: JSON.stringify(body),
		operation: null,
	};
}

/**
 * The stored level: the `console` method, with `log` folded into `info` so the
 * stored set stays {debug, info, warn, error}. Any other severity is mapped by
 * its number.
 */
function logLevel(severityText: string, severityNumber: number): string {
	if (severityText === "log") {
		return "info";
	}
	if (STORED_LEVELS.has(severityText)) {
		return severityText;
	}
	if (severityNumber >= SEVERITY_ERROR) {
		return "error";
	}
	if (severityNumber >= SEVERITY_WARN) {
		return "warn";
	}
	return severityNumber >= SEVERITY_INFO ? "info" : "debug";
}

/**
 * What went wrong in a failed span with no exception event: the status message,
 * or failing that the `error.type` workerd derives from the outcome or the HTTP
 * status.
 */
function errorMessage(
	statusMessage: string,
	attributes: Record<string, unknown>
): string | null {
	if (statusMessage !== "") {
		return statusMessage;
	}
	const errorType = attributes["error.type"];
	return errorType === undefined || errorType === null
		? null
		: String(errorType);
}

/** Friendly `kind` for the UI: root span from its trigger, children from name. */
function friendlyKind(faasTrigger: unknown, name: string): string {
	if (typeof faasTrigger === "string") {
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

/** The `KeyValue`s at `field` of `message`, as a plain object. */
function decodeAttributes(
	message: Reader,
	field: number,
	decodeInt64: DecodeInt64 = int64ToJson
): Record<string, unknown> {
	const attributes: Record<string, unknown> = {};
	while (message.next()) {
		if (message.field === field) {
			setKeyValue(attributes, message.message(), decodeInt64);
		} else {
			message.skip();
		}
	}
	return attributes;
}

/**
 * Sets the `KeyValue` in `keyValue` on `target`, as an own property even for a
 * key such as `__proto__`: logged objects are the developer's data.
 */
function setKeyValue(
	target: Record<string, unknown>,
	keyValue: Reader,
	decodeInt64: DecodeInt64 = int64ToJson
): void {
	let key = "";
	let value: unknown = null;
	while (keyValue.next()) {
		if (keyValue.field === 1) {
			key = keyValue.string();
		} else if (keyValue.field === 2) {
			value = decodeAnyValue(keyValue.message(), decodeInt64);
		} else {
			keyValue.skip();
		}
	}
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

/** How an int64 is stored, including those nested in arrays and objects. */
type DecodeInt64 = (value: bigint) => number | string;

function decodeAnyValue(anyValue: Reader, decodeInt64: DecodeInt64): unknown {
	let value: unknown = null;
	while (anyValue.next()) {
		switch (anyValue.field) {
			case 1:
				value = anyValue.string();
				break;
			case 2:
				value = anyValue.varint() !== 0n;
				break;
			case 3:
				value = decodeInt64(BigInt.asIntN(64, anyValue.varint()));
				break;
			case 4:
				value = anyValue.double();
				break;
			case 5: {
				// ArrayValue
				const array = anyValue.message();
				const values: unknown[] = [];
				while (array.next()) {
					if (array.field === 1) {
						values.push(decodeAnyValue(array.message(), decodeInt64));
					} else {
						array.skip();
					}
				}
				value = values;
				break;
			}
			case 6:
				// KeyValueList: a logged object.
				value = decodeAttributes(anyValue.message(), 1, decodeInt64);
				break;
			case 7:
				value = toHex(anyValue.bytes());
				break;
			default:
				anyValue.skip();
		}
	}
	return value;
}

/** Downcast to number where safe, else string, so it survives `JSON.stringify`. */
function int64ToJson(value: bigint): number | string {
	return value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
		? Number(value)
		: value.toString();
}

/** Epoch nanoseconds to epoch milliseconds, keeping microseconds. */
function nsToMs(ns: bigint): number {
	return Number(ns / 1000n) / 1000;
}

function toHex(bytes: Uint8Array): string {
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_FIXED32 = 5;

const textDecoder = new TextDecoder();

/**
 * Reads the fields of one protobuf message: call `next()` to advance to the
 * next field, then read its value with the method for its type, or `skip()` it.
 */
class Reader {
	field = 0;
	#wireType = 0;
	#pos: number;
	#end: number;
	#view: DataView;

	constructor(
		private readonly buffer: Uint8Array,
		start = 0,
		end = buffer.length
	) {
		this.#pos = start;
		this.#end = end;
		this.#view = new DataView(
			buffer.buffer,
			buffer.byteOffset,
			buffer.byteLength
		);
	}

	next(): boolean {
		if (this.#pos >= this.#end) {
			return false;
		}
		const tag = Number(this.varint());
		this.field = tag >>> 3;
		this.#wireType = tag & 7;
		return true;
	}

	varint(): bigint {
		let result = 0n;
		let shift = 0n;
		for (;;) {
			if (this.#pos >= this.#end) {
				throw new Error("truncated OTLP message");
			}
			const byte = this.buffer[this.#pos++];
			result |= BigInt(byte & 0x7f) << shift;
			if (byte < 0x80) {
				return result;
			}
			shift += 7n;
		}
	}

	fixed64(): bigint {
		return this.#view.getBigUint64(this.#take(8), true);
	}

	double(): number {
		return this.#view.getFloat64(this.#take(8), true);
	}

	bytes(): Uint8Array {
		const length = Number(this.varint());
		const start = this.#take(length);
		return this.buffer.subarray(start, start + length);
	}

	string(): string {
		return textDecoder.decode(this.bytes());
	}

	message(): Reader {
		const length = Number(this.varint());
		const start = this.#take(length);
		return new Reader(this.buffer, start, start + length);
	}

	skip(): void {
		switch (this.#wireType) {
			case WIRE_VARINT:
				this.varint();
				break;
			case WIRE_FIXED64:
				this.#take(8);
				break;
			case WIRE_LENGTH_DELIMITED:
				this.#take(Number(this.varint()));
				break;
			case WIRE_FIXED32:
				this.#take(4);
				break;
			default:
				throw new Error(`unsupported protobuf wire type ${this.#wireType}`);
		}
	}

	/** Advances past `length` bytes, returning where they start. */
	#take(length: number): number {
		const start = this.#pos;
		if (start + length > this.#end) {
			throw new Error("truncated OTLP message");
		}
		this.#pos += length;
		return start;
	}
}
