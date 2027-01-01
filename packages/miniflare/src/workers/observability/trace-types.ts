/** A span as written by the collector (attributes still a plain object). */
export interface SpanInput {
	/** Count this user Worker HTTP invocation after its parent is resolved. */
	countRequest?: boolean;
	traceId: string;
	spanId: string;
	parentId: string | null;
	/** Owning worker (service) name, for multi-worker attribution/filtering. */
	service: string | null;
	name: string | null;
	kind: string | null;
	startMs: number;
	/** Null while the span is still open. */
	durationMs: number | null;
	outcome: string | null;
	error: string | null;
	attributes: Record<string, unknown> | null;
}

/** Fields set when a span closes. */
export interface SpanClose {
	durationMs: number;
	outcome: string | null;
	error: string | null;
	/** Final attributes merged in at close (e.g. status code, cpu/wall time). */
	attributes: Record<string, unknown> | null;
}

/** A serialized log record awaiting a store-owned sequence number. */
export interface LogInput {
	traceId: string;
	spanId: string | null;
	tsMs: number;
	level: string;
	message: string;
	operation: string | null;
}

/**
 * Usage to add to a Worker's counter for one meter, such as `kv.get`. The
 * store keeps one monotonic counter per Worker and meter (see `usage.ts`).
 */
export interface UsageInput {
	/** Owning worker name; empty for an unnamed worker. */
	worker: string;
	meter: string;
	quantity: number;
}

/**
 * Where an invocation's tail events come from, as Miniflare core and plugins
 * pass it in the collector's props.
 */
export interface TailSource {
	/** Owning worker name, for multi-worker attribution. */
	worker?: string;
	/**
	 * False for Miniflare's own services, such as the Workflows engine: their
	 * spans are recorded, but what they do is not the user's usage. Defaults
	 * to true.
	 */
	countUsage?: boolean;
}
