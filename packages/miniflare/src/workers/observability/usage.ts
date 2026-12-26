/**
 * Maps one invocation's tail events to what it did: requests served, binding
 * calls made, rows and keys touched, so local development shows what code
 * does before it is deployed. The observability collector counts every
 * invocation with it, into the trace store's `usage` table.
 *
 * Quantities are what happened: a `sendBatch()` is one `queues.send` call, a
 * WebSocket message is a WebSocket message, and a Durable Object `get()` of
 * three keys is one `storage_get` call.
 *
 * Meter names (`<product>.<operation>`) are part of the `usage` table's
 * contract with the Local Explorer's readers: add meters freely, never rename
 * them.
 *
 * The counts come from the user spans workerd emits for binding calls, so
 * they cover supported KV, R2, D1 and Queue calls without instrumenting each
 * simulator, and they cover remote bindings too. Durable Object storage meters
 * are ready for workerd versions that export those spans.
 */

export type Usage = Record<string, number>;

/**
 * Durable Object classes that dev tooling adds and that never run on
 * Cloudflare. The Vite plugin runs user code inside its module runner object,
 * so counting those invocations would double-count every request; the
 * binding calls they make are still the user's and are counted.
 */
const DEV_ONLY_OBJECTS = new Set(["__VITE_RUNNER_OBJECT__"]);

export interface InvocationStart {
	executionModel: string;
	/** The invoked class or named entrypoint, when workerd reports it. */
	entrypoint?: string;
	/** True when another invocation called this one, e.g. via a service binding. */
	hasParent: boolean;
	/** Whether the invocation's request count is handled by this stream. */
	countRequest?: boolean;
	info: { type: string; batchSize?: number; info?: { type: string } };
}

export interface InvocationEnd {
	cpuTimeMs: number;
	wallTimeMs: number;
}

type Attributes = Record<string, unknown>;

/** Binding spans counted as one call each, by span name. */
const CALLS: Record<string, string> = {
	kv_put: "kv.put",
	kv_delete: "kv.delete",
	kv_list: "kv.list",
	r2_get: "r2.get",
	r2_head: "r2.head",
	r2_put: "r2.put",
	r2_list: "r2.list",
	r2_delete: "r2.delete",
	r2_createMultipartUpload: "r2.create_multipart_upload",
	r2_uploadPart: "r2.upload_part",
	r2_completeMultipartUpload: "r2.complete_multipart_upload",
	r2_abortMultipartUpload: "r2.abort_multipart_upload",
	queue_send: "queues.send",
	durable_object_storage_get: "durable_objects.storage_get",
	durable_object_storage_kv_get: "durable_objects.storage_get",
	durable_object_storage_list: "durable_objects.storage_list",
	durable_object_storage_kv_list: "durable_objects.storage_list",
	durable_object_storage_put: "durable_objects.storage_put",
	durable_object_storage_kv_put: "durable_objects.storage_put",
	durable_object_storage_delete: "durable_objects.storage_delete",
	durable_object_storage_kv_delete: "durable_objects.storage_delete",
	durable_object_storage_deleteAll: "durable_objects.storage_delete_all",
};

/** Accumulates the usage of a single invocation. */
export class InvocationUsage {
	readonly usage: Usage = {};
	#start: InvocationStart | undefined;

	add(meter: string, quantity: number): void {
		if (quantity > 0 && Number.isFinite(quantity)) {
			this.usage[meter] = (this.usage[meter] ?? 0) + quantity;
		}
	}

	start(start: InvocationStart): void {
		this.#start = start;
		if (isDevOnly(start)) {
			return;
		}
		if (start.executionModel === "durableObject") {
			const message =
				start.info.type === "hibernatableWebSocket" &&
				start.info.info?.type === "message";
			this.add(
				message
					? "durable_objects.websocket_messages"
					: "durable_objects.requests",
				1
			);
			return;
		}
		// A request entered from outside; a call from another Worker, e.g.
		// over a service binding, has a parent.
		if (start.countRequest !== false) {
			this.add(
				start.hasParent ? "workers.service_binding_calls" : "workers.requests",
				1
			);
		}
		if (start.info.type === "queue") {
			this.add("queues.messages_delivered", start.info.batchSize ?? 0);
		}
	}

	/** Account for a closed span from its name and the attributes it carried. */
	span(name: string, attributes: Attributes): void {
		const call = CALLS[name];
		if (call !== undefined) {
			this.add(call, 1);
		} else if (name === "kv_get" || name === "kv_getWithMetadata") {
			this.add("kv.get", 1);
			// A bulk get reads several keys in one call.
			this.add(
				"kv.keys_read",
				number(attributes["cloudflare.kv.query.keys.count"]) || 1
			);
		} else if (name.startsWith("d1_")) {
			this.add(
				"d1.rows_read",
				number(attributes["cloudflare.d1.response.rows_read"])
			);
			this.add(
				"d1.rows_written",
				number(attributes["cloudflare.d1.response.rows_written"])
			);
		} else if (
			name === "durable_object_storage_exec" ||
			name === "durable_object_storage_ingest"
		) {
			this.add("durable_objects.sql_exec", 1);
			this.add(
				"durable_objects.sql_rows_read",
				number(attributes["cloudflare.durable_object.response.rows_read"])
			);
			this.add(
				"durable_objects.sql_rows_written",
				number(attributes["cloudflare.durable_object.response.rows_written"])
			);
		}
	}

	end(end: InvocationEnd): void {
		if (this.#start !== undefined && isDevOnly(this.#start)) {
			return;
		}
		if (this.#start?.executionModel === "durableObject") {
			this.add("durable_objects.wall_ms", end.wallTimeMs);
			return;
		}
		this.add("workers.cpu_ms", end.cpuTimeMs);
	}
}

function isDevOnly(start: InvocationStart): boolean {
	return (
		start.executionModel === "durableObject" &&
		start.entrypoint !== undefined &&
		DEV_ONLY_OBJECTS.has(start.entrypoint)
	);
}

function number(value: unknown): number {
	if (typeof value === "number") {
		return value;
	}
	if (typeof value === "bigint") {
		return Number(value);
	}
	return 0;
}
