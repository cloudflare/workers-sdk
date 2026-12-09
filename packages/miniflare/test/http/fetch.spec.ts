import { Blob } from "node:buffer";
import { execFile } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { setImmediate } from "node:timers/promises";
import { URLSearchParams } from "node:url";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import {
	DeferredPromise,
	DispatchFetchDispatcher,
	fetch,
	FormData,
	Miniflare,
} from "miniflare";
import { errors, MockAgent, Pool } from "undici";
import { assert, onTestFinished, test, vi } from "vitest";
import { WebSocketServer } from "ws";
import { singleModuleManifest, useDispose, useServer } from "../test-shared";
import type { CloseEvent, MessageEvent } from "miniflare";
import type { AddressInfo } from "node:net";

const noop = () => {};

test("fetch: performs regular http request", async ({ expect }) => {
	const upstream = (await useServer((req, res) => res.end("upstream"))).http;
	const res = await fetch(upstream);
	expect(await res.text()).toBe("upstream");
});
test("fetch: rejects excessive content encodings without crashing the process", async ({
	expect,
}) => {
	const upstream = (
		await useServer((_req, res) => {
			res.writeHead(200, {
				"content-encoding": "gzip, gzip, gzip, gzip, gzip, gzip",
				"content-length": "1",
			});
			res.flushHeaders();
			res.socket?.end();
		})
	).http;

	// An orphaned response stream used to emit an unhandled error after fetch
	// rejected. Run in a child so that the regression must preserve process exit.
	const result = await promisify(execFile)(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
const { fetch } = await import(process.argv[2]);
await assert.rejects(fetch(process.argv[1]), (error) => {
  assert.match(error.cause?.message ?? "", /too many content-encodings/);
  return true;
});
await setTimeout(100);
console.log("fetch rejected safely");
`,
			upstream.href,
			new URL("../../dist/src/index.js", import.meta.url).href,
		],
		{ timeout: 10_000 }
	);
	expect(result.stdout.trim()).toBe("fetch rejected safely");
	expect(result.stderr).toBe("");
});
test("fetch: performs http request with form data", async ({ expect }) => {
	const echoUpstream = (
		await useServer((req, res) => {
			let body = "";
			req.on("data", (chunk) => (body += chunk));
			req.on("end", () => res.end(body));
		})
	).http;
	const body = new FormData();
	body.append("a", "1");
	body.append("b", new URLSearchParams({ x: "1", y: "2", z: "3" }));
	body.append("c", new Blob(["abc"]), "file.txt");
	const res = await fetch(echoUpstream, { method: "POST", body });
	const text = await res.text();
	expect(text).toMatch(/Content-Disposition: form-data; name="a"\r\n\r\n1/);
	expect(text).toMatch(
		/Content-Disposition: form-data; name="b"\r\n\r\nx=1&y=2&z=3/
	);
	expect(text).toMatch(
		/Content-Disposition: form-data; name="c"; filename="file.txt"\r\nContent-Type: application\/octet-stream\r\n\r\nabc/
	);
});
test("fetch: performs web socket upgrade", async ({ expect }) => {
	const server = await useServer(noop, (ws, req) => {
		ws.send("hello client");
		ws.send(req.headers["user-agent"] ?? "");
		ws.addEventListener("message", ({ data }) => ws.send(data));
	});
	const res = await fetch(server.http, {
		headers: { upgrade: "websocket", "user-agent": "Test" },
	});
	const webSocket = res.webSocket;
	assert(webSocket);

	const eventPromise = new DeferredPromise<void>();
	const messages: MessageEvent["data"][] = [];
	webSocket.addEventListener("message", (e) => {
		messages.push(e.data);
		if (e.data === "hello server") {
			eventPromise.resolve();
		}
	});
	webSocket.accept();
	webSocket.send("hello server");

	await eventPromise;
	expect(messages).toEqual(["hello client", "Test", "hello server"]);
});
test("fetch: performs web socket upgrade with Sec-WebSocket-Protocol header", async ({
	expect,
}) => {
	const server = await useServer(noop, (ws, req) => {
		ws.send(req.headers["sec-websocket-protocol"] ?? "");
	});
	const res = await fetch(server.http, {
		headers: {
			upgrade: "websocket",
			"Sec-WebSocket-Protocol": "protocol1, proto2,p3",
		},
	});
	const webSocket = res.webSocket;
	assert(webSocket);
	const eventPromise = new DeferredPromise<MessageEvent>();
	webSocket.addEventListener("message", eventPromise.resolve);
	webSocket.accept();

	const event = await eventPromise;
	expect(event.data).toBe("protocol1,proto2,p3");
});
test("fetch: includes headers from web socket upgrade response", async ({
	expect,
}) => {
	const server = http.createServer();
	const wss = new WebSocketServer({ server });
	wss.on("connection", (ws) => {
		ws.send("hello");
		ws.close();
	});
	wss.on("headers", (headers) => {
		headers.push("Set-Cookie: key=value");
	});
	const port = await new Promise<number>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			onTestFinished(() => {
				server.close();
			});
			resolve((server.address() as AddressInfo).port);
		});
	});
	const res = await fetch(`http://127.0.0.1:${port}`, {
		headers: { upgrade: "websocket" },
	});
	expect(res.webSocket).toBeDefined();
	expect(res.headers.getSetCookie()[0]).toBe("key=value");
});
test(
	"fetch: dispatches close events on client and server close",
	{ retry: 3 },
	async ({ expect }) => {
		let clientCloses = 0;
		let serverCloses = 0;
		const clientClosePromise = new DeferredPromise<void>();
		const serverClosePromise = new DeferredPromise<void>();

		const server = await useServer(noop, (ws, req) => {
			if (req.url?.startsWith("/client")) {
				ws.on("close", (code, reason) => {
					expect(code).toBe(3001);
					expect(reason.toString()).toBe("Client Close");
					if (req.url === "/client/event-listener") {
						ws.close(3002, "Server Event Listener Close");
					}

					clientCloses++;
					if (clientCloses === 2) {
						clientClosePromise.resolve();
					}
				});
			} else if (req.url === "/server") {
				ws.on("message", (data) => {
					if (data.toString() === "close") {
						ws.close(3003, "Server Close");
					}
				});
				ws.on("close", (code, reason) => {
					expect(code).toBe(3003);
					expect(reason.toString()).toBe("Server Close");

					serverCloses++;
					if (serverCloses === 2) {
						serverClosePromise.resolve();
					}
				});
			}
		});

		// Check client-side close
		async function clientSideClose(closeInEventListener: boolean) {
			const path = closeInEventListener ? "/client/event-listener" : "/client";
			const res = await fetch(new URL(path, server.http), {
				headers: { upgrade: "websocket" },
			});
			const webSocket = res.webSocket;
			assert(webSocket);
			const closeEventPromise = new DeferredPromise<CloseEvent>();
			webSocket.addEventListener("close", closeEventPromise.resolve);
			webSocket.accept();
			webSocket.close(3001, "Client Close");
			const closeEvent = await closeEventPromise;
			expect(closeEvent.code).toBe(3001);
			expect(closeEvent.reason).toBe("Client Close");
		}
		await clientSideClose(false);
		await clientSideClose(true);
		await clientClosePromise;

		// Check server-side close
		async function serverSideClose(closeInEventListener: boolean) {
			const res = await fetch(new URL("/server", server.http), {
				headers: { upgrade: "websocket" },
			});
			const webSocket = res.webSocket;
			assert(webSocket);
			const closeEventPromise = new DeferredPromise<CloseEvent>();
			webSocket.addEventListener("close", (event) => {
				if (closeInEventListener) {
					webSocket.close(3004, "Client Event Listener Close");
				}
				closeEventPromise.resolve(event);
			});
			webSocket.accept();
			webSocket.send("close");
			const closeEvent = await closeEventPromise;
			expect(closeEvent.code).toBe(3003);
			expect(closeEvent.reason).toBe("Server Close");
		}
		await serverSideClose(false);
		await serverSideClose(true);
		await serverClosePromise;
	}
);
test("fetch: throws on ws(s) protocols", async ({ expect }) => {
	await expect(
		fetch("ws://localhost/", {
			headers: { upgrade: "websocket" },
		})
	).rejects.toThrow(
		new TypeError(
			"Fetch API cannot load: ws://localhost/\nMake sure you're using http(s):// URLs for WebSocket requests via fetch."
		)
	);
	await expect(
		fetch("wss://localhost/", {
			headers: { upgrade: "websocket" },
		})
	).rejects.toThrow(
		new TypeError(
			"Fetch API cannot load: wss://localhost/\nMake sure you're using http(s):// URLs for WebSocket requests via fetch."
		)
	);
});
test("fetch: requires GET for web socket upgrade", async ({ expect }) => {
	const server = await useServer(
		(req, res) => {
			expect(req.method).toBe("POST");
			res.end("http response");
		},
		() => {
			throw new Error("Test failed");
		}
	);
	await expect(
		fetch(server.http, {
			method: "POST",
			headers: { upgrade: "websocket" },
		})
	).rejects.toThrow(new TypeError("fetch failed"));
});
test("fetch: returns regular response if no WebSocket response returned", async ({
	expect,
}) => {
	const server = await useServer((req, res) => {
		res.writeHead(404, "Not Found", { "Content-Type": "text/html" });
		res.end("<p>Not Found</p>");
	});
	const res = await fetch(server.http, { headers: { upgrade: "websocket" } });
	expect(res.status).toBe(404);
	expect(res.headers.get("Content-Type")).toBe("text/html");
	expect(await res.text()).toBe("<p>Not Found</p>");
});

test.for(["follow", "manual"] as const)(
	"fetch: respects WebSocket redirect mode %s and limits redirect loops",
	async (redirect, { expect }) => {
		let requests = 0;
		const server = await useServer((_req, res) => {
			requests++;
			res.writeHead(302, { Location: "/loop" });
			res.end();
		});
		const response = fetch(server.http, {
			headers: { Upgrade: "websocket" },
			redirect,
		});
		if (redirect === "follow") {
			await expect(response).rejects.toThrow("Maximum redirects exceeded");
			expect(requests).toBe(11);
		} else {
			const res = await response;
			expect(res.status).toBe(302);
			expect(res.headers.get("Location")).toBe("/loop");
			await res.text();
			expect(requests).toBe(1);
		}
	}
);

test("fetch: handles bodyless WebSocket replies without crashing the process", async ({
	expect,
}) => {
	const upstream = await useServer((req, res) => {
		if (req.url === "/target") {
			res.end("redirected");
		} else {
			res.writeHead(Number(req.url?.slice(1)), { Location: "/target" });
			res.end();
		}
	});
	// Response construction errors in a socket listener must reject dispatch,
	// rather than escaping the promise and terminating the calling process.
	const result = await promisify(execFile)(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
import assert from "node:assert/strict";
const { fetch } = await import(process.argv[2]);
for (const status of [204, 205, 304]) {
  for (const redirect of ["manual", "follow"]) {
    const res = await fetch(new URL("/" + status, process.argv[1]), {
      headers: { Upgrade: "websocket" }, redirect,
    });
    const followed = status === 304 && redirect === "follow";
    assert.equal(res.status, followed ? 200 : status);
    assert.equal(await res.text(), followed ? "redirected" : "");
    if (!followed) assert.equal(res.body, null);
  }
}
await assert.rejects(fetch(new URL("/700", process.argv[1]), {
  headers: { Upgrade: "websocket" },
}), RangeError);
console.log("bodyless replies handled safely");
`,
			upstream.http.href,
			new URL("../../dist/src/index.js", import.meta.url).href,
		],
		{ timeout: 10_000 }
	);
	expect(result.stdout.trim()).toBe("bodyless replies handled safely");
	expect(result.stderr).toBe("");
});

test("fetch: closes intermediate WebSocket redirect connections promptly", async ({
	expect,
}) => {
	let intermediateClosed = false;
	const server = http.createServer({ keepAliveTimeout: 60_000 }, (req, res) => {
		if (req.url === "/") {
			req.socket.once("close", () => {
				intermediateClosed = true;
			});
			res.writeHead(302, {
				Location: "/target",
				"Content-Length": "0",
				Connection: "keep-alive",
			});
			res.end();
		} else {
			res.end("redirected");
		}
	});
	const port = await new Promise<number>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			onTestFinished(
				() =>
					new Promise<void>((resolve, reject) => {
						server.closeAllConnections();
						server.close((error) => (error ? reject(error) : resolve()));
					})
			);
			resolve((server.address() as AddressInfo).port);
		});
	});
	const res = await fetch(`http://127.0.0.1:${port}`, {
		headers: { Upgrade: "websocket" },
	});
	expect(await res.text()).toBe("redirected");
	await expect.poll(() => intermediateClosed, { timeout: 1_000 }).toBe(true);
});

test.for([
	{
		from: "http://worker.test",
		to: "https://worker.test",
		preserve: true,
		preserveHost: true,
	},
	{
		from: "http://worker.test:80",
		to: "https://worker.test:443",
		preserve: true,
		preserveHost: true,
	},
	{
		from: "http://worker.test:8080",
		to: "https://worker.test:8080",
		preserve: true,
		preserveHost: true,
	},
	{
		from: "https://worker.test",
		to: "http://worker.test",
		preserve: false,
		preserveHost: true,
	},
	{
		from: "http://worker.test:8080",
		to: "https://worker.test:8443",
		preserve: false,
		preserveHost: false,
	},
	{
		from: "http://worker.test",
		to: "https://other.test",
		preserve: false,
		preserveHost: false,
	},
])(
	"fetch: preserves WebSocket redirect credentials=$preserve from $from to $to",
	async ({ from, to, preserve, preserveHost }, { expect }) => {
		const server = await useServer((req, res) => {
			if (req.url === "/") {
				res.writeHead(302, { Location: new URL("/target", to).href });
				res.end();
			} else {
				res.end(
					JSON.stringify({
						authorization: req.headers.authorization ?? null,
						cookie: req.headers.cookie ?? null,
						host: req.headers.host,
					})
				);
			}
		});
		// Route the logical origins to loopback without binding privileged ports or
		// requiring certificates; the real WebSocket client still makes each request.
		const request = http.request;
		function routeRequest(options: http.RequestOptions) {
			return request({
				...options,
				protocol: "http:",
				host: "127.0.0.1",
				port: server.http.port,
				defaultPort: 80,
				createConnection: undefined,
				agent: false,
			});
		}
		const plain = vi
			.spyOn(http, "request")
			.mockImplementation((options) =>
				routeRequest(options as http.RequestOptions)
			);
		const secure = vi
			.spyOn(https, "request")
			.mockImplementation((options) =>
				routeRequest(options as https.RequestOptions)
			);
		onTestFinished(() => {
			plain.mockRestore();
			secure.mockRestore();
		});
		const res = await fetch(from, {
			headers: {
				Upgrade: "websocket",
				Authorization: "Bearer app-token",
				Cookie: "app-cookie=present",
				Host: "app-host.test",
			},
		});
		expect(await res.json()).toEqual({
			authorization: preserve ? "Bearer app-token" : null,
			cookie: preserve ? "app-cookie=present" : null,
			host: preserveHost ? "app-host.test" : server.http.host,
		});
	}
);

test.for([false, true])(
	"dispatchFetch: strips WebSocket credentials when a TLS upgrade leaves the runtime (authenticate=%s)",
	async (authenticate, { expect }) => {
		const externalRequests: http.IncomingHttpHeaders[] = [];
		const external = await useServer((req, res) => {
			externalRequests.push(req.headers);
			res.writeHead(302, { Location: "http://worker.test/callback" });
			res.end();
		});
		const mf = new Miniflare({
			cf: false,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`export default {
							fetch(request) {
								if (new URL(request.url).pathname === "/start") {
									return Response.redirect("https://worker.test/target");
								}
								return Response.json({
									authorization: request.headers.get("Authorization"),
									cookie: request.headers.get("Cookie"),
								});
							}
						}`),
					},
				},
			],
		});
		useDispose(mf);
		await mf.ready;

		// Keep the external HTTPS hop on loopback, while letting dispatchFetch
		// perform its real origin routing and per-hop runtime authentication.
		const request = http.request;
		const secure = vi.spyOn(https, "request").mockImplementation((options) =>
			request({
				...(options as https.RequestOptions),
				protocol: "http:",
				host: "127.0.0.1",
				port: external.http.port,
				defaultPort: 80,
				createConnection: undefined,
				agent: false,
			})
		);
		onTestFinished(() => secure.mockRestore());
		const unsafeRuntimeRequestAuthorization = vi.fn(
			(authorization: string | null) =>
				`Runtime secret ${JSON.stringify(authorization)}`
		);
		const res = await mf.dispatchFetch(
			"http://worker.test/start",
			{
				headers: {
					Upgrade: "websocket",
					Authorization: "Bearer app-token",
					Cookie: "app-cookie=present",
				},
			},
			authenticate ? { unsafeRuntimeRequestAuthorization } : undefined
		);
		expect(await res.json()).toEqual({
			authorization: authenticate ? "Runtime secret null" : null,
			cookie: null,
		});
		expect(externalRequests).toHaveLength(1);
		expect(externalRequests[0].authorization).toBeUndefined();
		expect(externalRequests[0].cookie).toBeUndefined();
		expect(JSON.stringify(externalRequests)).not.toContain("secret");
		expect(
			Object.keys(externalRequests[0]).filter((name) => name.startsWith("mf-"))
		).toEqual([]);
		expect(unsafeRuntimeRequestAuthorization.mock.calls).toEqual(
			authenticate ? [["Bearer app-token"], [null]] : []
		);
	}
);

test("fetch: DispatchFetchDispatcher normalizes object header values", async ({
	expect,
}) => {
	const server = await useServer((req, res) => {
		res.end(JSON.stringify(req.headersDistinct));
	});
	const origin = server.http.origin;
	const runtimeDispatcher = new Pool(origin);
	onTestFinished(() => runtimeDispatcher.close());
	const dispatcher = new DispatchFetchDispatcher(
		runtimeDispatcher,
		runtimeDispatcher,
		origin,
		origin
	);
	const { body } = await dispatcher.request({
		origin,
		path: "/",
		method: "GET",
		headers: {
			"x-zero": 0,
			"x-empty": "",
			"x-undefined": undefined,
			"x-multiple": ["first", "second"],
		},
	});
	const headers = await body.json();
	expect(headers).toHaveProperty("x-zero", ["0"]);
	expect(headers).toHaveProperty("x-empty", [""]);
	expect(headers).not.toHaveProperty("x-undefined");
	expect(headers).toHaveProperty("x-multiple", ["first, second"]);
});

test.for(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"])(
	"fetch: DispatchFetchDispatcher reuses connections across %s requests",
	async (method, { expect }) => {
		// Forcing `options.reset = true` closed the connection after every request, burning
		// one ephemeral port per dispatch in `TIME_WAIT` until it expired
		let connectionCount = 0;
		const server = http.createServer((req, res) => res.end("ok"));
		server.on("connection", () => connectionCount++);
		const port = await new Promise<number>((resolve) => {
			server.listen(0, "127.0.0.1", () => {
				onTestFinished(
					() =>
						new Promise<void>((resolve, reject) => {
							server.closeAllConnections();
							server.close((err) => (err ? reject(err) : resolve()));
						})
				);
				resolve((server.address() as AddressInfo).port);
			});
		});

		const origin = `http://127.0.0.1:${port}`;
		const runtimeDispatcher = new Pool(origin);
		onTestFinished(() => runtimeDispatcher.close());
		// Both origins match, so requests take the runtime dispatch path
		const dispatcher = new DispatchFetchDispatcher(
			runtimeDispatcher,
			runtimeDispatcher,
			origin,
			origin
		);
		const requestCount = 200;
		for (let i = 0; i < requestCount; i++) {
			const res = await fetch(`${origin}/`, {
				dispatcher,
				method,
				...(method === "GET" || method === "HEAD" ? {} : { body: "hello" }),
			});
			expect(await res.text()).toBe(method === "HEAD" ? "" : "ok");
		}
		// Allow a second connection while the first is being returned to the pool
		// Without keep-alive this would be one connection per request
		expect(connectionCount).toBeLessThanOrEqual(3);
		expect(connectionCount).toBeLessThan(requestCount);
	}
);
test.for(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"])(
	"fetch: DispatchFetchDispatcher surfaces stale %s failures without replay",
	async (method, { expect }) => {
		const origin = "http://runtime.test";
		const runtimeDispatcher = new MockAgent();
		runtimeDispatcher.disableNetConnect();
		onTestFinished(() => runtimeDispatcher.close());

		const runtimePool = runtimeDispatcher.get(origin);
		runtimePool
			.intercept({ path: "/", method })
			.replyWithError(new errors.SocketError("stale connection"));
		runtimePool.intercept({ path: "/", method }).reply(200, "ok");

		const dispatcher = new DispatchFetchDispatcher(
			runtimeDispatcher,
			runtimeDispatcher,
			origin,
			origin
		);
		await expect(fetch(origin, { dispatcher, method })).rejects.toThrow(
			"fetch failed"
		);
		const res = await fetch(origin, { dispatcher, method });
		expect(await res.text()).toBe(method === "HEAD" ? "" : "ok");
		runtimeDispatcher.assertNoPendingInterceptors();
	}
);
test.for(["GET", "POST", "PUT", "DELETE", "PATCH"])(
	"fetch: DispatchFetchDispatcher does not replay a partial %s response",
	async (method, { expect }) => {
		const requests: http.IncomingMessage[] = [];
		const pendingResponse = new DeferredPromise<http.ServerResponse>();
		const server = await useServer((req, res) => {
			requests.push(req);
			if (requests.length === 1) {
				res.writeHead(200, {
					"content-length": "10",
					etag: '"retry-test"',
				});
				res.write("hello");
				pendingResponse.resolve(res);
				return;
			}
			res.end("ok");
		});
		const origin = server.http.origin;
		const runtimeDispatcher = new Pool(origin, { connections: 1 });
		onTestFinished(() => runtimeDispatcher.close());
		const dispatcher = new DispatchFetchDispatcher(
			runtimeDispatcher,
			runtimeDispatcher,
			origin,
			origin
		);

		const res = await fetch(new URL("/mutate", server.http), {
			method,
			dispatcher,
		});
		assert(res.body);
		const reader = res.body.getReader();
		expect(await reader.read()).toEqual({
			done: false,
			value: new TextEncoder().encode("hello"),
		});
		const failure = expect(reader.read()).rejects.toThrow();
		(await pendingResponse).destroy();
		await failure;
		expect(requests).toHaveLength(1);
		const recovered = await fetch(origin, { method, dispatcher });
		expect(await recovered.text()).toBe("ok");
		expect(requests).toHaveLength(2);
	}
);
test.for(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"])(
	"fetch: DispatchFetchDispatcher does not replay a processed %s on a reused socket",
	async (method, { expect }) => {
		let requests = 0;
		const sockets = new Set<http.IncomingMessage["socket"]>();
		const server = await useServer((req, res) => {
			requests++;
			sockets.add(req.socket);
			req.resume();
			req.on("end", () => {
				if (requests === 2) {
					res.destroy();
				} else {
					res.end("ok");
				}
			});
		});
		const origin = server.http.origin;
		const runtimeDispatcher = new Pool(origin, { connections: 1 });
		onTestFinished(() => runtimeDispatcher.close());
		const dispatcher = new DispatchFetchDispatcher(
			runtimeDispatcher,
			runtimeDispatcher,
			origin,
			origin
		);
		const init = {
			method,
			dispatcher,
			body: method === "GET" || method === "HEAD" ? undefined : "hello",
		};
		const warmup = await fetch(origin, init);
		expect(await warmup.text()).toBe(method === "HEAD" ? "" : "ok");
		await expect(fetch(origin, init)).rejects.toThrow("fetch failed");
		expect(requests).toBe(2);
		expect(sockets.size).toBe(1);
		const recovered = await fetch(origin, init);
		expect(await recovered.text()).toBe(method === "HEAD" ? "" : "ok");
		expect(requests).toBe(3);
		expect(sockets.size).toBe(2);
	}
);

test("fetch: closes the runtime connection once a rejected WebSocket upgrade body is read", async ({
	expect,
}) => {
	const mf = new Miniflare({
		host: "127.0.0.1",
		cf: false,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-01-01",
					manifest: singleModuleManifest(`export default {
						fetch() {
							return new Response("unauthorized", { status: 401 });
						}
					}`),
				},
			},
		],
	});
	useDispose(mf);
	await mf.ready;

	const before = new Set(
		(
			process as unknown as { _getActiveHandles(): unknown[] }
		)._getActiveHandles()
	);
	const res = await mf.dispatchFetch("http://127.0.0.1/", {
		headers: {
			Upgrade: "websocket",
			Connection: "Upgrade",
			"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
			"Sec-WebSocket-Version": "13",
		},
	});
	expect(res.status).toBe(401);
	expect(await res.text()).toBe("unauthorized");
	await setImmediate();
	const dangling = (process as unknown as { _getActiveHandles(): unknown[] })
		._getActiveHandles()
		.filter(
			(handle): handle is net.Socket =>
				handle instanceof net.Socket && !before.has(handle) && !handle.destroyed
		);
	expect(
		dangling,
		"no socket to the runtime may linger once the response body is consumed"
	).toEqual([]);
});

test("dispatchFetch: keeps Content-Encoding on a compressed WebSocket upgrade rejection", async ({
	expect,
}) => {
	const mf = new Miniflare({
		host: "127.0.0.1",
		cf: false,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-01-01",
					manifest: singleModuleManifest(`export default {
						fetch() {
							return new Response("unauthorized", {
								status: 401,
								headers: { "Content-Encoding": "gzip" },
							});
						}
					}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://127.0.0.1/", {
		headers: { Upgrade: "websocket", "Accept-Encoding": "gzip" },
	});
	expect(res.status).toBe(401);
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(gunzipSync(await res.arrayBuffer()).toString()).toBe("unauthorized");
});

test("dispatchFetch: removes Content-Encoding from a successful WebSocket upgrade", async ({
	expect,
}) => {
	const mf = new Miniflare({
		host: "127.0.0.1",
		cf: false,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-01-01",
					manifest: singleModuleManifest(`export default {
						fetch() {
							const [client, server] = Object.values(new WebSocketPair());
							server.accept();
							return new Response(null, { status: 101, webSocket: client });
						}
					}`),
				},
			},
		],
	});
	useDispose(mf);

	// Accepting gzip makes Miniflare's entry Worker add the header.
	const res = await mf.dispatchFetch("http://127.0.0.1/", {
		headers: { Upgrade: "websocket", "Accept-Encoding": "gzip" },
	});
	expect(res.status).toBe(101);
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(res.headers.get("MF-Content-Encoding")).toBe("gzip");
});
