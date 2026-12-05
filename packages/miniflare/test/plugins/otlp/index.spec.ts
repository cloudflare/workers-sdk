import { newWebSocketRpcSession, RpcTarget } from "capnweb";
import { Miniflare } from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose, useServer } from "../../test-shared";
import type { RemoteProxyConnectionString } from "miniflare";

const script = `export default {
	async fetch(request, env) {
		try {
			const response = await env.OTLP.ingest({ resourceSpans: [] }, { contentType: "application/json" });
			return new Response(null, { status: response.status });
		} catch (err) {
			return new Response(err.message, { status: 500 });
		}
	}
}`;

class MockOtlpIngester extends RpcTarget {
	ingest(payload: unknown, options: { contentType?: string } | null) {
		const accepted =
			options?.contentType === "application/json" &&
			JSON.stringify(payload) === JSON.stringify({ resourceSpans: [] });

		return new Response(null, { status: accepted ? 202 : 400 });
	}
}

function otlpWorker(proxyUrl?: URL) {
	return {
		config: {
			name: "otlp",
			compatibilityDate: "2025-04-28",
			manifest: singleModuleManifest(script),
			env: {
				OTLP: { type: "otlp" as const, dev: { remote: true } },
			},
		},
		dev: {
			remoteProxyConnectionString: proxyUrl as
				| RemoteProxyConnectionString
				| undefined,
		},
	};
}

describe("OTLP binding", () => {
	test("requires a remote proxy session", async ({ expect }) => {
		const mf = new Miniflare({ workers: [otlpWorker()] });
		useDispose(mf);

		const response = await mf.dispatchFetch("http://localhost/");
		expect(response.status).toBe(500);
		expect(await response.text()).toContain(
			"Binding OTLP needs to be run remotely"
		);
	});

	test("forwards ingest calls to the remote binding", async ({ expect }) => {
		const { http: proxyUrl } = await useServer(
			(_req, res) => {
				res.statusCode = 500;
				res.end("Expected RPC WebSocket");
			},
			(socket) => {
				newWebSocketRpcSession(
					socket as unknown as WebSocket,
					new MockOtlpIngester()
				);
			}
		);
		const mf = new Miniflare({ workers: [otlpWorker(proxyUrl)] });
		useDispose(mf);

		const response = await mf.dispatchFetch("http://localhost/");
		expect(await response.text()).toBe("");
		expect(response.status).toBe(202);
	});
});
