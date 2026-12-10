/**
 * The OTLP binding's type in `wrangler types` output. The runtime provides this
 * binding without a published type, so the shape is inlined to keep generated
 * declarations self-contained until workers-types ships one. Keep it in sync
 * with `OtlpIngester` in @cloudflare/config.
 */
export const OTLP_BINDING_TYPE = `{
		ingest(
			payload: Uint8Array | ArrayBuffer | string | Record<string, unknown>,
			options?: { contentType?: "application/x-protobuf" | "application/json" } | null
		): Promise<Response>;
	}`;
