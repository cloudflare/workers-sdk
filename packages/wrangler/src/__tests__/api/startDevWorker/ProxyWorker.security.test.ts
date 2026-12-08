import assert from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { request, type Dispatcher } from "undici";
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

	async function start(serverHostname = "0.0.0.0", remote = true) {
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
				server: { hostname: serverHostname, port: 0 },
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
		{ serverHostname: "::", hostname: "[2001:db8::1]" },
	])(
		"allows the configured listener $serverHostname",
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

	it("preserves programmatic fetches with a URL different from the listener", async ({
		expect,
	}) => {
		const res = await worker.fetch("http://worker.example:8787/state");
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ previewToken: "preview-token" });
	});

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

	it("validates requests queued before remote preview is ready", async ({
		expect,
	}) => {
		const proxy = worker.raw.proxy;
		await proxy.sendMessageToProxyWorker({ type: "pause" });
		const res = dispatch("http://localhost:8787/write", {
			method: "POST",
			headers: { Origin: "https://attacker.example" },
			body: "attacker",
		});
		await proxy.sendMessageToProxyWorker({
			type: "play",
			proxyData: previewData(),
		});
		expect((await res).status).toBe(403);
		expect(forwarded).not.toHaveBeenCalled();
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
