/**
 * The local observability collector. Miniflare designates it as workerd's OTLP
 * collector (`tracing.otlp`, with `exportLogs`), so workerd POSTs each
 * invocation's spans to its `/v1/traces` and its logs to `/v1/logs`.
 * `otlp-to-store.ts` turns those into the spans and logs stored in the
 * `TraceStore` Durable Object hosted by this same worker. The endpoint for
 * querying that store is also defined here.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import {
	decodeExportLogsServiceRequest,
	decodeExportTraceServiceRequest,
} from "./otlp-to-store";
import { TraceStore } from "./trace-store";
import { TraceWriter } from "./trace-writer";
import type { TracedServices } from "./otlp-to-store";
import type { LogInput, SpanInput } from "./trace-types";

// Re-export so the embedded worker registers the DO class under its namespace.
export { TraceStore };

interface Env {
	TRACE_STORE: DurableObjectNamespace<TraceStore>;
	TRACE_BATCH_SIZE: number;
	TRACED_SERVICES: TracedServices;
}

let writer: TraceWriter | undefined;

export default class LocalObservabilityCollector extends WorkerEntrypoint<Env> {
	/**
	 * Reads from the trace store. A single `POST /query` runs read-only SQL against
	 * the `spans` and `logs` tables. The Local Explorer's Observability API
	 * forwards requests here, so the UI's built-in views and any coding agent all
	 * go through this one endpoint. The query validation lives in
	 * `TraceStore.query`.
	 */
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const store = this.env.TRACE_STORE.get(
			this.env.TRACE_STORE.idFromName("singleton")
		);
		// workerd's OTLP exporter (`tracing.otlp`) posts every traced invocation's
		// spans and logs here.
		if (url.pathname === "/v1/traces" && request.method === "POST") {
			const { spans, logs } = decodeExportTraceServiceRequest(
				new Uint8Array(await request.arrayBuffer()),
				this.env.TRACED_SERVICES
			);
			await this.#persist(store, spans, logs);
			// An empty `ExportTraceServiceResponse`.
			return new Response(null, {
				headers: { "content-type": "application/x-protobuf" },
			});
		}
		if (url.pathname === "/v1/logs" && request.method === "POST") {
			const logs = decodeExportLogsServiceRequest(
				new Uint8Array(await request.arrayBuffer()),
				this.env.TRACED_SERVICES
			);
			await this.#persist(store, [], logs);
			// An empty `ExportLogsServiceResponse`.
			return new Response(null, {
				headers: { "content-type": "application/x-protobuf" },
			});
		}
		if (url.pathname === "/query" && request.method === "POST") {
			const { sql, params } = (await request.json()) as {
				sql?: string;
				params?: SqlStorageValue[];
			};
			if (typeof sql !== "string") {
				return Response.json({ error: "missing 'sql'" }, { status: 400 });
			}
			try {
				return Response.json(await store.query(sql, params ?? []));
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return Response.json({ error: message }, { status: 400 });
			}
		}
		// Delete all captured spans and logs. Separate from the read-only `/query`
		// path on purpose — this is the one mutation the store exposes.
		if (url.pathname === "/clear" && request.method === "POST") {
			writer ??= new TraceWriter(this.env.TRACE_BATCH_SIZE);
			await writer.clear(store);
			return Response.json({ success: true });
		}
		return new Response("not found", { status: 404 });
	}

	/** Stores one export's rows, waiting for room rather than dropping any. */
	async #persist(
		store: DurableObjectStub<TraceStore>,
		spans: SpanInput[],
		logs: LogInput[]
	): Promise<void> {
		if (spans.length === 0 && logs.length === 0) {
			return;
		}
		writer ??= new TraceWriter(this.env.TRACE_BATCH_SIZE);
		const owner = writer.createOwner(store);
		try {
			await writer.enqueueCompletedSpans(owner, spans);
			await writer.enqueueLogs(owner, logs);
		} finally {
			await writer.drain(owner);
		}
	}
}
