import { bindings, defineWorker } from "../public";
import type { InferEnv, OtlpIngester } from "../public";

const config = defineWorker({
	name: "agent",
	compatibilityDate: "2025-04-28",
	env: {
		OTLP: bindings.otlp(),
	},
});

declare const env: InferEnv<typeof config>;
const otlp: OtlpIngester = env.OTLP;
const response: Promise<Response> = otlp.ingest(new Uint8Array([1, 2]));
void response;
void otlp.ingest(new ArrayBuffer(1), {
	contentType: "application/x-protobuf",
});
void otlp.ingest('{"resourceSpans":[]}');
void otlp.ingest({ resourceSpans: [] }, null);
// @ts-expect-error Only protobuf and JSON payloads are supported.
void otlp.ingest(new Uint8Array([1]), { contentType: "text/plain" });
// @ts-expect-error Payloads are bytes, OTLP/JSON text, or an OTLP/JSON object.
void otlp.ingest(1);
