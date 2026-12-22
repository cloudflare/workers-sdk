import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { Request } from "undici";
import { describe, it, vi } from "vitest";
import proxyWorkerPath from "worker:startDevWorker/ProxyWorker";
import type { ProxyWorkerIncomingRequestBody } from "../../../api/startDevWorker/events";

vi.unmock("undici");

// Load the bundled Worker so its runtime types do not leak into Node's globals.
const proxyWorkerCode = transformSync(readFileSync(proxyWorkerPath, "utf8"), {
	format: "cjs",
}).code;
type ProxyWorkerModule = {
	ProxyWorker: new (
		state: { getWebSockets(): never[] },
		env: {
			PROXY_CONTROLLER_AUTH_SECRET: string;
			LOCAL_SERVER_HOSTNAME: string;
		}
	) => {
		fetch(request: Request): Response | Promise<Response>;
		requestQueue: Map<Request, unknown>;
		requestRetryQueue: Map<Request, unknown>;
	};
};

// Records the responses it transforms and passes their bodies through as they are
class FakeHTMLRewriter {
	static transformed: Response[] = [];
	onDocument() {
		return this;
	}
	transform(response: Response) {
		FakeHTMLRewriter.transformed.push(response);
		return new Response(response.body, response);
	}
}

function createProxyWorker(
	userWorkerFetch: typeof globalThis.fetch,
	serverHostname = "localhost"
) {
	const workerModule = { exports: {} };
	runInNewContext(proxyWorkerCode, {
		module: workerModule,
		exports: workerModule.exports,
		require: createRequire(import.meta.url),
		fetch: userWorkerFetch,
		Request,
		Response: class extends Response {
			constructor(...args: ConstructorParameters<typeof Response>) {
				super(...args);
				Object.assign(this.headers, {
					getAll: () => this.headers.getSetCookie(),
				});
			}
		},
		URL,
		setTimeout,
		HTMLRewriter: FakeHTMLRewriter,
		// Node's Headers lacks the Workers getAll() method used by the proxy.
		Headers: class extends Headers {
			getAll() {
				return this.getSetCookie();
			}
		},
	});
	const { ProxyWorker } = workerModule.exports as ProxyWorkerModule;

	const secret = "proxy-controller-secret";
	const proxy = new ProxyWorker(
		{ getWebSockets: () => [] },
		{
			PROXY_CONTROLLER_AUTH_SECRET: secret,
			LOCAL_SERVER_HOSTNAME: serverHostname,
		}
	);
	function send(event: ProxyWorkerIncomingRequestBody) {
		return proxy.fetch(
			Object.assign(
				new Request("http://controller", {
					headers: { Authorization: secret },
				}),
				{ cf: { hostMetadata: event } }
			)
		);
	}
	return { proxy, send };
}

describe("ProxyWorker remote preview listener validation", () => {
	it.for([
		{ hostname: "192.168.1.2", status: 200 },
		{ hostname: "[2001:db8::1]", status: 200 },
		{ hostname: "attacker.example", status: 403 },
	])(
		"validates Host $hostname on an IPv6 wildcard listener",
		async ({ hostname, status }, { expect }) => {
			const userWorkerFetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValue(new Response("ok"));
			const { proxy, send } = createProxyWorker(userWorkerFetch, "::");
			await send({
				type: "play",
				proxyData: {
					userWorkerUrl: {
						protocol: "https:",
						hostname: "preview.example",
						port: "443",
					},
					headers: { "cf-workers-preview-token": "preview-token" },
				},
			});
			const origin = `http://${hostname}:8787`;
			const response = await proxy.fetch(
				new Request(`${origin}/state`, {
					headers: { Host: `${hostname}:8787`, Origin: origin },
				})
			);
			expect(response.status).toBe(status);
			expect(userWorkerFetch).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
		}
	);
});

describe("ProxyWorker programmatic authentication", () => {
	it.for([null, "", "Bearer app-token"])(
		"restores programmatic Authorization %s before forwarding",
		async (authorization, { expect }) => {
			const userWorkerFetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValue(new Response("ok"));
			const { proxy, send } = createProxyWorker(userWorkerFetch);
			await send({
				type: "play",
				proxyData: {
					userWorkerUrl: {
						protocol: "https:",
						hostname: "preview.example",
						port: "443",
					},
					headers: { "cf-workers-preview-token": "preview-token" },
				},
			});
			const response = await proxy.fetch(
				new Request("http://worker.example/", {
					headers: {
						Origin: "https://frontend.example",
						Authorization: `Wrangler-Proxy proxy-controller-secret ${JSON.stringify(authorization)}`,
					},
				})
			);
			expect(response.status).toBe(200);
			const [, forwarded] = userWorkerFetch.mock.calls[0];
			expect(new Headers(forwarded?.headers).get("Authorization")).toBe(
				authorization
			);
		}
	);
});

describe("ProxyWorker reload retries", () => {
	it.for(["before", "after"] as const)(
		"retries an inflight request that fails %s the replacement Worker starts",
		async (failureOrder, { expect }) => {
			const oldRequest = Promise.withResolvers<Response>();
			const userWorkerFetch = vi
				.fn<typeof globalThis.fetch>()
				.mockReturnValueOnce(oldRequest.promise)
				.mockResolvedValue(new Response("replacement worker"));
			const { proxy, send } = createProxyWorker(userWorkerFetch);
			const oldOrigin = {
				protocol: "http:",
				hostname: "localhost",
				port: "10001",
			};
			const newOrigin = { ...oldOrigin, port: "10002" };
			await send({
				type: "play",
				proxyData: { userWorkerUrl: oldOrigin, headers: {} },
			});
			const response = proxy.fetch(new Request("http://dummy/long"));
			expect(userWorkerFetch).toHaveBeenCalledExactlyOnceWith(
				new URL("http://localhost:10001/long"),
				expect.any(Request)
			);

			await send({ type: "pause" });
			if (failureOrder === "after") {
				await send({
					type: "play",
					proxyData: { userWorkerUrl: newOrigin, headers: {} },
				});
			}
			oldRequest.reject(new TypeError("Old worker connection closed"));
			if (failureOrder === "before") {
				await vi.waitFor(() => {
					expect(proxy.requestRetryQueue.size).toBe(1);
				});
				expect(userWorkerFetch).toHaveBeenCalledTimes(1);
				await send({
					type: "play",
					proxyData: { userWorkerUrl: newOrigin, headers: {} },
				});
			}

			// No further requests or controller messages should be needed to wake the retry.
			await vi.waitFor(() => {
				expect(userWorkerFetch).toHaveBeenCalledTimes(2);
			});
			expect(userWorkerFetch).toHaveBeenLastCalledWith(
				new URL("http://localhost:10002/long"),
				expect.any(Request)
			);
			expect(await (await response).text()).toBe("replacement worker");
		}
	);
});

describe("ProxyWorker remote preview queue", () => {
	it("validates requests queued before remote preview is ready", async ({
		expect,
	}) => {
		const userWorkerFetch = vi.fn<typeof globalThis.fetch>();
		const { proxy, send } = createProxyWorker(userWorkerFetch);
		await send({ type: "pause" });
		const request = new Request("http://localhost:8787/write", {
			method: "POST",
			headers: { Host: "localhost:8787", Origin: "https://attacker.example" },
			body: "attacker",
		});
		const response = proxy.fetch(request);
		expect(proxy.requestQueue.has(request)).toBe(true);
		expect(userWorkerFetch).not.toHaveBeenCalled();

		await send({
			type: "play",
			proxyData: {
				userWorkerUrl: {
					protocol: "https:",
					hostname: "preview.example",
					port: "443",
				},
				headers: {
					"cf-workers-preview-token": "preview-token",
					Cookie: "CF_Authorization=access-token",
				},
			},
		});
		expect((await response).status).toBe(403);
		expect(proxy.requestQueue.size).toBe(0);
		expect(userWorkerFetch).not.toHaveBeenCalled();
	});
});

describe("ProxyWorker html responses", () => {
	const gzippedHtml = gzipSync("<p>Hello</p>");

	async function fetchHtml(
		liveReload: boolean,
		body: typeof gzippedHtml | null = gzippedHtml
	) {
		FakeHTMLRewriter.transformed = [];
		const userWorkerFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
			new Response(body, {
				headers: {
					"Content-Type": "text/html",
					"Content-Encoding": "gzip",
					"Content-Length": String(gzippedHtml.byteLength),
				},
			})
		);
		const { proxy, send } = createProxyWorker(userWorkerFetch);
		await send({
			type: "play",
			proxyData: {
				userWorkerUrl: {
					protocol: "http:",
					hostname: "localhost",
					port: "10001",
				},
				headers: {},
				liveReload,
			},
		});
		return proxy.fetch(
			new Request("http://localhost/", {
				method: body === null ? "HEAD" : "GET",
			})
		);
	}

	// Rewriting decodes the html, and sending it on with its Content-Encoding
	// encoded it again in a way that held a streamed body back:
	// https://github.com/cloudflare/workers-sdk/issues/6577
	it("passes html through as it is without live reload", async ({ expect }) => {
		const response = await fetchHtml(false);

		expect(FakeHTMLRewriter.transformed).toHaveLength(0);
		expect(response.headers.get("Content-Encoding")).toBe("gzip");
		expect(Buffer.from(await response.arrayBuffer())).toEqual(gzippedHtml);
	});

	it("sends rewritten html on without its encoding headers", async ({
		expect,
	}) => {
		const response = await fetchHtml(true);

		expect(FakeHTMLRewriter.transformed).toHaveLength(1);
		expect(response.headers.get("Content-Type")).toBe("text/html");
		expect(response.headers.has("Content-Encoding")).toBe(false);
		expect(response.headers.has("Content-Length")).toBe(false);
	});

	it("preserves the representation headers on bodyless HTML", async ({
		expect,
	}) => {
		const response = await fetchHtml(true, null);

		expect(FakeHTMLRewriter.transformed).toHaveLength(0);
		expect(response.headers.get("Content-Encoding")).toBe("gzip");
		expect(response.headers.get("Content-Length")).toBe(
			String(gzippedHtml.byteLength)
		);
	});
});
