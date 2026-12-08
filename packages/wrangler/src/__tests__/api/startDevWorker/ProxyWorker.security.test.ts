import assert from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { Request } from "miniflare";
import { Agent, fetch, request, type Dispatcher } from "undici";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { DevEnv } from "../../../api/startDevWorker";
import { RuntimeController } from "../../../api/startDevWorker/BaseController";
import { mockAccountId, mockApiToken } from "../../helpers/mock-account-id";
import { mockConsoleMethods } from "../../helpers/mock-console";
import { useTeardown } from "../../helpers/teardown";
import type {
	BundleCompleteEvent,
	ProxyData,
} from "../../../api/startDevWorker/events";
import type { Worker } from "../../../api/startDevWorker/types";
import type { IncomingMessage, ServerResponse } from "node:http";

vi.unmock("child_process");
vi.unmock("undici");

describe("remote preview request security", () => {
	mockConsoleMethods();
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const teardown = useTeardown();
	let worker: Worker;
	let previewOrigin: URL;
	let marker: string;
	const forwarded = vi.fn((req: IncomingMessage, res: ServerResponse) => {
		let body = "";
		req.setEncoding("utf8");
		req.on("data", (chunk: string) => {
			body += chunk;
		});
		req.on("end", () => {
			if (req.url === "/redirect-external-and-back") {
				res.writeHead(302, {
					Location: new URL("/redirect-back", previewOrigin).href,
				});
				res.end();
				return;
			}
			if (req.url === "/redirect-back") {
				res.writeHead(302, {
					Location: "http://worker.example:8787/callback",
				});
				res.end();
				return;
			}
			if (req.url === "/redirect") {
				res.writeHead(302, {
					Location: new URL("/state", previewOrigin).href,
				});
				res.end();
				return;
			}
			if (req.method === "POST") {
				marker = body;
			}
			res.setHeader("Content-Type", "application/json");
			res.end(
				JSON.stringify({
					marker,
					previewToken: req.headers["cf-workers-preview-token"] ?? null,
					cookie: req.headers.cookie ?? null,
				})
			);
		});
	});
	const previewServer = createServer(forwarded);
	const upgraded: IncomingMessage[] = [];
	let websocketCallbackUrl: URL;
	previewServer.on("upgrade", (req, socket) => {
		upgraded.push(req);
		let location: URL | undefined;
		if (req.url === "/websocket-external-and-back") {
			location = new URL("/websocket-redirect-back", previewOrigin);
		} else if (req.url === "/websocket-redirect-back") {
			location = websocketCallbackUrl;
		} else if (req.url === "/websocket-redirect") {
			location = new URL("/websocket-target", previewOrigin);
		}
		if (location) {
			socket.end(
				`HTTP/1.1 302 Found\r\nLocation: ${location.href}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`
			);
		} else {
			socket.end(
				"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
			);
		}
	});

	function previewData(): ProxyData {
		return {
			userWorkerUrl: {
				protocol: previewOrigin.protocol,
				hostname: previewOrigin.hostname,
				port: previewOrigin.port,
			},
			headers: {
				"cf-workers-preview-token": "preview-token",
				Cookie: "CF_Authorization=access-token",
			},
		};
	}

	// Replace the hosted preview runtime while keeping Wrangler's config,
	// bundler, proxy construction, bindings, and controller messages intact.
	class PreviewRuntime extends RuntimeController {
		get mf() {
			return undefined;
		}
		onBundleStart = vi.fn();
		onPreviewTokenExpired = vi.fn();
		onBundleComplete(event: BundleCompleteEvent) {
			this.emitReloadCompleteEvent({
				...event,
				type: "reloadComplete",
				proxyData: previewData(),
			});
		}
	}

	async function start(
		serverHostname = "0.0.0.0",
		remote = true,
		secure = false
	) {
		const devEnv = new DevEnv(
			remote
				? { runtimeFactories: [(bus) => new PreviewRuntime(bus)] }
				: undefined
		);
		teardown(() => devEnv.teardown());
		const reloaded = once(devEnv, "reloadComplete");
		const result = await devEnv.startWorker({
			name: "preview-security-test",
			entrypoint: "index.js",
			compatibilityDate: "2025-01-01",
			dev: {
				server: { hostname: serverHostname, port: 0, secure },
				remote,
				inspector: false,
				persist: false,
			},
		});
		await reloaded;
		await result.ready;
		await devEnv.proxy.runtimeMessageMutex.drained();
		return result;
	}

	async function dispatch(
		url: string,
		init: {
			method?: Dispatcher.HttpMethod;
			headers?: Record<string, string | undefined>;
			body?: string;
		} = {}
	) {
		// Use the HTTP listener to preserve the browser's original Host and Origin.
		const target = new URL(url);
		const res = await request(new URL(target.pathname, await worker.url), {
			...init,
			headers: { Host: target.host, ...init.headers },
		});
		return new Response(await res.body.text(), { status: res.statusCode });
	}

	beforeAll(async () => {
		previewServer.listen(0, "127.0.0.1");
		await once(previewServer, "listening");
		const address = previewServer.address();
		assert(address && typeof address !== "string");
		previewOrigin = new URL(`http://127.0.0.1:${address.port}`);
	});
	afterAll(
		() =>
			new Promise<void>((resolve, reject) => {
				previewServer.close((error) => (error ? reject(error) : resolve()));
			})
	);
	beforeEach(async () => {
		marker = "baseline";
		forwarded.mockClear();
		upgraded.length = 0;
		await seed({
			"index.js": `let marker = "baseline";
			export default {
				async fetch(request) {
					if (request.method === "POST") marker = await request.text();
					return Response.json({
						marker,
						previewToken: request.headers.get("cf-workers-preview-token"),
						cookie: request.headers.get("Cookie"),
					});
				}
			};`,
		});
		worker = await start();
	});

	it.for([
		{ method: "POST", headers: { Origin: "https://attacker.example" } },
		{
			method: "POST",
			headers: {
				Origin: "http://localhost:8787",
				"Sec-Fetch-Site": "cross-site",
			},
		},
		{ method: "GET", headers: { "Sec-Fetch-Site": "cross-site" } },
		{ method: "HEAD", headers: { "Sec-Fetch-Site": "cross-site" } },
		{ method: "GET", headers: { "Sec-Fetch-Site": "same-site" } },
		{ method: "POST", headers: { Origin: "null" } },
		{ method: "POST", headers: { Origin: "invalid" } },
		{ method: "POST", headers: { Origin: "http://localhost:9000" } },
		{ method: "POST", headers: { Origin: "https://localhost:8787" } },
	] as const)(
		"rejects $method with $headers before forwarding",
		async (init, { expect }) => {
			const res = await dispatch("http://localhost:8787/write", init);
			expect(res.status).toBe(403);
			expect(forwarded).not.toHaveBeenCalled();
			expect(marker).toBe("baseline");
		}
	);

	it("rejects the hosted preview origin", async ({ expect }) => {
		const res = await dispatch("http://localhost:8787/write", {
			method: "POST",
			headers: { Origin: previewOrigin.origin },
			body: "attacker",
		});
		expect(res.status).toBe(403);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it.for([
		{ "User-Agent": "Mozilla/5.0" },
		{ Referer: "https://attacker.example/" },
		{ "Sec-Fetch-Mode": "no-cors" },
		{ "Sec-Fetch-Mode": "cors", "User-Agent": "Mozilla/5.0" },
		{ "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
		{ "Sec-Fetch-Dest": "image" },
		{ "Sec-Fetch-User": "?1" },
		{ Accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
		{ Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
	])(
		"rejects browser headers %s without Origin or Sec-Fetch-Site",
		async (headers, { expect }) => {
			const res = await dispatch("http://localhost:8787/state", { headers });
			expect(res.status).toBe(403);
			expect(forwarded).not.toHaveBeenCalled();
		}
	);

	it.for([
		"localhost:8787/path",
		"attacker@localhost:8787",
		"localhost:8787?query",
		"localhost:8787#fragment",
	])("rejects malformed Host %s", async (host, { expect }) => {
		const res = await dispatch("http://localhost:8787/write", {
			method: "POST",
			headers: { Host: host },
			body: "attacker",
		});
		expect(res.status).toBe(403);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it.for([
		{ serverHostname: "localhost", hostname: "localhost" },
		{ serverHostname: "127.0.0.1", hostname: "127.0.0.1" },
		{ serverHostname: "::1", hostname: "[::1]" },
		{ serverHostname: "0:0:0:0:0:0:0:1", hostname: "[::1]" },
		{ serverHostname: "*", hostname: "[2001:db8::1]" },
		{ serverHostname: "*", hostname: "192.168.1.2" },
	])(
		"allows Host $hostname on the configured listener $serverHostname",
		async ({ serverHostname, hostname }, { expect }) => {
			await worker.dispose();
			worker = await start(serverHostname);
			const origin = `http://${hostname}:8787`;
			const res = await dispatch(`${origin}/write`, {
				method: "POST",
				headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
				body: "developer",
			});
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
			const rejected = await dispatch("http://other.example:8787/write");
			expect(rejected.status).toBe(403);
			expect(forwarded).toHaveBeenCalledTimes(1);
		}
	);

	// Miniflare's control URL uses IPv4, which a literal `::` listener may not
	// accept on Windows. ProxyWorker.test.ts covers its Host policy there.
	it.skipIf(process.platform === "win32")(
		"passes the literal IPv6 wildcard hostname to the proxy",
		async ({ expect }) => {
			await worker.dispose();
			worker = await start("::");
			expect(worker.raw.proxy.proxyWorkerOptions).toMatchObject({
				workers: [{ bindings: { LOCAL_SERVER_HOSTNAME: "::" } }],
			});
			const origin = "http://[2001:db8::1]:8787";
			const res = await dispatch(`${origin}/write`, {
				method: "POST",
				headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
				body: "developer",
			});
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
			const rejected = await dispatch("http://other.example:8787/write");
			expect(rejected.status).toBe(403);
			expect(forwarded).toHaveBeenCalledTimes(1);
		}
	);

	it.for([undefined, "http://worker.example:8787", "https://frontend.example"])(
		"preserves programmatic fetches with virtual Origin %s",
		async (origin, { expect }) => {
			const res = await worker.fetch("http://worker.example:8787/write", {
				method: "POST",
				headers: origin ? { Origin: origin } : {},
				body: "programmatic developer",
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({
				marker: "programmatic developer",
				previewToken: "preview-token",
			});
			const [forwardedRequest] = forwarded.mock.calls[0];
			expect(JSON.stringify(forwardedRequest.headers)).not.toContain(
				worker.raw.proxy.secret
			);
			expect(forwardedRequest.headers.origin).toBe(origin);
		}
	);

	it("preserves programmatic Request inputs and their virtual origins", async ({
		expect,
	}) => {
		const res = await worker.fetch(
			new Request("http://worker.example:8787/write", {
				method: "POST",
				headers: { Origin: "http://worker.example:8787" },
				body: "programmatic request",
				cf: {
					clientAcceptEncoding: "identity",
					hostMetadata: { test: "original metadata" },
				},
			})
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ marker: "programmatic request" });
		const [forwardedRequest] = forwarded.mock.calls[0];
		const cfBlob = forwardedRequest.headers["mf-cf-blob"];
		assert(typeof cfBlob === "string");
		expect(JSON.parse(cfBlob)).toMatchObject({
			clientAcceptEncoding: "identity",
			hostMetadata: { test: "original metadata" },
		});
	});

	it.for(["identity", "gzip"])(
		"preserves programmatic Accept-Encoding %s without a cf override",
		async (encoding, { expect }) => {
			const res = await worker.fetch("http://worker.example:8787/state", {
				headers: { "Accept-Encoding": encoding },
			});
			expect(res.status).toBe(200);
			await res.text();
			const [forwardedRequest] = forwarded.mock.calls[0];
			expect(forwardedRequest.headers["accept-encoding"]).toBe(encoding);
			expect(forwardedRequest.headers["mf-cf-blob"]).toBeUndefined();
		}
	);

	it.for([undefined, "", "Bearer app-token"])(
		"preserves programmatic Authorization %s",
		async (authorization, { expect }) => {
			const res = await worker.fetch("http://worker.example:8787/state", {
				headers:
					authorization === undefined ? {} : { Authorization: authorization },
			});
			expect(res.status).toBe(200);
			await res.text();
			const [forwardedRequest] = forwarded.mock.calls[0];
			// Empty HTTP headers are omitted by the runtime's transport. The
			// dispatch and proxy tests cover restoration before serialization.
			expect(forwardedRequest.headers.authorization).toBe(
				authorization || undefined
			);
			expect(JSON.stringify(forwardedRequest.headers)).not.toContain(
				worker.raw.proxy.secret
			);
		}
	);

	it("rejects forged programmatic authentication over HTTP", async ({
		expect,
	}) => {
		const res = await dispatch("http://localhost:8787/write", {
			method: "POST",
			headers: {
				Origin: "https://attacker.example",
				Authorization: "Wrangler-Proxy wrong-secret null",
			},
			body: "attacker",
		});
		expect(res.status).toBe(403);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it("does not send programmatic authentication to redirect targets", async ({
		expect,
	}) => {
		const res = await worker.fetch("http://worker.example:8787/redirect");
		expect(res.status).toBe(200);
		await res.text();
		expect(forwarded).toHaveBeenCalledTimes(2);
		for (const [forwardedRequest] of forwarded.mock.calls) {
			expect(JSON.stringify(forwardedRequest.headers)).not.toContain(
				worker.raw.proxy.secret
			);
		}
	});

	it.for([undefined, "Bearer app-token"])(
		"authenticates programmatic redirect callbacks with Authorization %s",
		async (authorization, { expect }) => {
			const res = await worker.fetch(
				"http://worker.example:8787/redirect-external-and-back",
				{
					headers: {
						Origin: "https://frontend.example",
						...(authorization ? { Authorization: authorization } : {}),
					},
				}
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ previewToken: "preview-token" });
			expect(forwarded).toHaveBeenCalledTimes(3);
			const requests = forwarded.mock.calls.map(([req]) => ({
				path: req.url,
				authorization: req.headers.authorization,
				previewToken: req.headers["cf-workers-preview-token"],
			}));
			expect(requests).toEqual([
				{
					path: "/redirect-external-and-back",
					authorization,
					previewToken: "preview-token",
				},
				{
					path: "/redirect-back",
					authorization: undefined,
					previewToken: undefined,
				},
				{
					path: "/callback",
					authorization: undefined,
					previewToken: "preview-token",
				},
			]);
			for (const [req] of forwarded.mock.calls) {
				expect(req.headers.origin).toBe("https://frontend.example");
				expect(JSON.stringify(req.headers)).not.toContain(
					worker.raw.proxy.secret
				);
			}
		}
	);

	it("does not send programmatic authentication to WebSocket redirect targets", async ({
		expect,
	}) => {
		const res = await worker.fetch(
			"http://worker.example:8787/websocket-redirect",
			{
				headers: { Upgrade: "websocket", Authorization: "Bearer app-token" },
			}
		);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("ok");
		expect(upgraded).toHaveLength(2);
		expect(upgraded[0].headers.authorization).toBe("Bearer app-token");
		expect(upgraded[1].headers.authorization).toBeUndefined();
		for (const req of upgraded) {
			expect(JSON.stringify(req.headers)).not.toContain(
				worker.raw.proxy.secret
			);
		}
	});

	it.for(["runtime", "virtual"])(
		"authenticates WebSocket redirect callbacks to the %s origin",
		async (origin, { expect }) => {
			websocketCallbackUrl = new URL(
				"/websocket-callback",
				origin === "runtime" ? await worker.url : "http://worker.example:8787"
			);
			const res = await worker.fetch(
				"http://worker.example:8787/websocket-external-and-back",
				{
					headers: {
						Upgrade: "websocket",
						Origin: "https://frontend.example",
						Authorization: "Bearer app-token",
					},
				}
			);
			expect(res.status).toBe(200);
			expect(await res.text()).toBe("ok");
			expect(
				upgraded.map((req) => ({
					path: req.url,
					authorization: req.headers.authorization,
					previewToken: req.headers["cf-workers-preview-token"],
				}))
			).toEqual([
				{
					path: "/websocket-external-and-back",
					authorization: "Bearer app-token",
					previewToken: "preview-token",
				},
				{
					path: "/websocket-redirect-back",
					authorization: undefined,
					previewToken: undefined,
				},
				{
					path: "/websocket-callback",
					authorization: undefined,
					previewToken: "preview-token",
				},
			]);
			for (const req of upgraded) {
				expect(req.headers.origin).toBe("https://frontend.example");
				expect(JSON.stringify(req.headers)).not.toContain(
					worker.raw.proxy.secret
				);
			}
		}
	);

	it.for(["attacker.example", "localhost.attacker.example", "a.localhost"])(
		"rejects a rebinding hostname %s even with matching browser provenance",
		async (hostname, { expect }) => {
			const origin = `http://${hostname}:8787`;
			const res = await dispatch(`${origin}/write`, {
				method: "POST",
				headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
				body: "attacker",
			});
			expect(res.status).toBe(403);
			expect(forwarded).not.toHaveBeenCalled();
		}
	);

	it.for(["localhost", "127.0.0.1", "[::1]", "192.168.1.2"])(
		"allows same-origin requests to %s and attaches remote credentials",
		async (hostname, { expect }) => {
			const origin = `http://${hostname}:8787`;
			const res = await dispatch(`${origin}/write`, {
				method: "POST",
				headers: {
					Origin: origin,
					"Sec-Fetch-Site": "same-origin",
					Cookie: "app-cookie=present",
					"User-Agent": "Mozilla/5.0",
				},
				body: "developer",
			});
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
			expect(await res.json()).toEqual({
				marker: "developer",
				previewToken: "preview-token",
				cookie: "app-cookie=present;CF_Authorization=access-token",
			});
		}
	);

	it.for([undefined, "none"])(
		"allows clients with Sec-Fetch-Site %s and no Origin",
		async (site, { expect }) => {
			const res = await dispatch("http://localhost:8787/state", {
				headers: site ? { "Sec-Fetch-Site": site } : {},
			});
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
		}
	);

	it("allows default Node fetch requests to the remote preview listener", async ({
		expect,
	}) => {
		const res = await fetch(new URL("/state", await worker.url));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			marker: "baseline",
			previewToken: "preview-token",
		});
		expect(forwarded).toHaveBeenCalledTimes(1);
		const [forwardedRequest] = forwarded.mock.calls[0];
		expect(forwardedRequest.headers["sec-fetch-mode"]).toBe("cors");
		expect(forwardedRequest.headers.origin).toBeUndefined();
		expect(forwardedRequest.headers["sec-fetch-site"]).toBeUndefined();
	});

	it.for(["same-origin", "none"])(
		"allows browser headers with Sec-Fetch-Site %s and no Origin",
		async (site, { expect }) => {
			const res = await dispatch("http://localhost:8787/state", {
				headers: {
					"Sec-Fetch-Site": site,
					"User-Agent": "Mozilla/5.0",
					"Sec-Fetch-Mode": "navigate",
					Accept: "text/html",
				},
			});
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
		}
	);

	it.for(["127.0.0.2", "127.255.255.254"])(
		"allows HTTP loopback alias %s without browser provenance",
		async (hostname, { expect }) => {
			const res = await dispatch(`http://${hostname}:8787/state`);
			expect(res.status).toBe(200);
			expect(forwarded).toHaveBeenCalledTimes(1);
		}
	);

	it.for(["126.255.255.255", "128.0.0.1", "192.168.1.2", "[2001:db8::1]"])(
		"rejects HTTP requests to %s without browser provenance",
		async (hostname, { expect }) => {
			const res = await dispatch(`http://${hostname}:8787/write`);
			expect(res.status).toBe(403);
			expect(forwarded).not.toHaveBeenCalled();
		}
	);

	it("allows HTTPS LAN requests without provenance headers", async ({
		expect,
		onTestFinished,
	}) => {
		await worker.dispose();
		worker = await start("0.0.0.0", true, true);
		const dispatcher = new Agent({ connect: { rejectUnauthorized: false } });
		onTestFinished(() => dispatcher.close());
		const res = await request(new URL("/state", await worker.url), {
			headers: { Host: "192.168.1.2:8787" },
			dispatcher,
		});
		expect(res.statusCode).toBe(200);
		expect(await res.body.json()).toMatchObject({
			previewToken: "preview-token",
		});
		forwarded.mockClear();
		const browserResponse = await request(new URL("/state", await worker.url), {
			headers: {
				Host: "192.168.1.2:8787",
				"User-Agent": "Mozilla/5.0",
			},
			dispatcher,
		});
		expect(browserResponse.statusCode).toBe(403);
		await browserResponse.body.dump();
		expect(forwarded).not.toHaveBeenCalled();
	});

	it("blocks a simple cross-site POST through the HTTP listener without changing state", async ({
		expect,
	}) => {
		const url = new URL("/write", await worker.url);
		const res = await request(url, {
			method: "POST",
			headers: {
				Origin: "https://attacker.example",
				"Sec-Fetch-Site": "cross-site",
				"Content-Type": "text/plain",
			},
			body: "attacker",
		});
		expect(res.statusCode).toBe(403);
		await res.body.dump();
		expect(forwarded).not.toHaveBeenCalled();
		const state = await request(new URL("/state", url));
		expect(state.statusCode).toBe(200);
		expect(await state.body.json()).toMatchObject({ marker: "baseline" });
	});

	it("preserves cross-origin requests in local development", async ({
		expect,
	}) => {
		await worker.dispose();
		worker = await start("127.0.0.1", false);
		const res = await dispatch("http://custom.example:8787/write", {
			method: "POST",
			headers: {
				Origin: "https://frontend.example",
				"Sec-Fetch-Site": "cross-site",
			},
			body: "local developer",
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			marker: "local developer",
			previewToken: null,
			cookie: null,
		});
		expect(forwarded).not.toHaveBeenCalled();
	});
});
