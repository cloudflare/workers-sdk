import assert from "node:assert";
import { Blob } from "node:buffer";
import http from "node:http";
import path from "node:path";
import { text } from "node:stream/consumers";
import { ReadableStream, WritableStream } from "node:stream/web";
import util from "node:util";
import {
	CorePaths,
	DeferredPromise,
	fetch,
	Miniflare,
	Request,
	Response,
	WebSocketPair,
} from "miniflare";
import { describe, onTestFinished, test } from "vitest";
import {
	EXPORTED_FIXTURES,
	singleModuleManifest,
	useDispose,
} from "../../../test-shared";
import type { Fetcher } from "@cloudflare/workers-types/experimental";
import type {
	MessageEvent,
	MiniflareOptions,
	ReplaceWorkersTypes,
	RequestInit as MiniflareRequestInit,
} from "miniflare";

// This file tests API proxy edge cases. Cache, D1, Durable Object and R2 tests
// make extensive use of the API proxy, testing their specific special cases.

const nullScript =
	'addEventListener("fetch", (event) => event.respondWith(new Response(null, { status: 404 })));';

function rpcWorkerOptions(script: string): MiniflareOptions {
	return {
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: { BINDING: { type: "worker", worker: "binding" } },
				},
				legacy: { serviceWorkerScript: nullScript },
			},
			{
				config: {
					name: "binding",
					// For `cache: "no-cache"`
					compatibilityDate: "2025-08-07",
					manifest: singleModuleManifest(script),
				},
			},
		],
	};
}

describe("ProxyClient", () => {
	test("supports service bindings with WebSockets", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: {
							CUSTOM: {
								type: "fetcher",
								handler() {
									const { 0: webSocket1, 1: webSocket2 } = new WebSocketPair();
									webSocket1.accept();
									webSocket1.addEventListener("message", (event) => {
										webSocket1.send(`echo:${event.data}`);
									});
									return new Response(null, {
										status: 101,
										webSocket: webSocket2,
									});
								},
							},
						},
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const { CUSTOM } = await mf.getBindings<{
			CUSTOM: ReplaceWorkersTypes<Fetcher>;
		}>();

		const res = await CUSTOM.fetch("http://placeholder/", {
			headers: { Upgrade: "websocket" },
		});
		assert(res.webSocket !== null);
		const eventPromise = new DeferredPromise<MessageEvent>();
		res.webSocket.addEventListener("message", eventPromise.resolve);
		res.webSocket.accept();
		res.webSocket.send("hello");
		const event = await eventPromise;
		expect(event.data).toBe("echo:hello");
	});

	test("preserves error codes and names thrown by RPC bindings", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: {
							BINDING: {
								type: "worker",
								worker: "binding",
								exportName: "BindingEntrypoint",
							},
						},
					},
					legacy: { serviceWorkerScript: nullScript },
				},
				{
					config: {
						name: "binding",
						compatibilityDate: "2025-05-01",
						compatibilityFlags: ["enhanced_error_serialization"],
						manifest: singleModuleManifest(`
							import { WorkerEntrypoint } from "cloudflare:workers";
							class BindingError extends Error {
								name = "BindingError";
								constructor(message, code, numericCode) {
									super(message);
									this.code = code;
									this.numericCode = numericCode;
								}
							}
							export class BindingEntrypoint extends WorkerEntrypoint {
								get(name) {
									throw new BindingError("Repository not found: " + name + ".", "NOT_FOUND", 10200);
								}
							}
							export default { fetch() { return new Response(null, { status: 404 }); } };
						`),
					},
				},
			],
		});
		useDispose(mf);

		const { BINDING } = await mf.getBindings<{
			BINDING: { get(name: string): Promise<never> };
		}>();

		let error: unknown;
		try {
			await BINDING.get("missing");
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({
			name: "BindingError",
			message: "Repository not found: missing.",
			code: "NOT_FOUND",
			numericCode: 10200,
		});
	});

	test("returns a synchronous socket from a service binding's connect()", async ({
		expect,
	}) => {
		const opts = rpcWorkerOptions(`
			export default {
				async connect(socket) {
					await socket.opened;
					await socket.close();
				}
			}
		`);
		opts.workers[1].config.compatibilityFlags = ["experimental"];
		const mf = new Miniflare(opts);
		useDispose(mf);
		const { BINDING } = await mf.getBindings<{
			BINDING: ReplaceWorkersTypes<Fetcher>;
		}>();
		const socket = BINDING.connect("example.test:80");
		expect("then" in socket).toBe(false);
		await socket.opened;
		await socket.close();
	});

	test("supports Workers RPC pipelining, callbacks and properties", async ({
		expect,
	}) => {
		const opts = rpcWorkerOptions(`
			import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
			class Counter extends RpcTarget {
				#count = 0;
				increment() { return ++this.#count; }
			}
			export default class extends WorkerEntrypoint {
				get property() { return "value"; }
				getCounter() { return new Counter(); }
				async callback(fn) { return \`called with \${await fn("arg")}\`; }
				increment(counter) { return counter.increment(); }
				text(response) { return response.text(); }
				header(headers) { return headers.get("x-test"); }
				colo(request) { return request.cf?.colo; }
				cache(request) { return request.cache; }
			}
		`);
		const mf = new Miniflare(opts);
		useDispose(mf);

		const { BINDING } = await mf.getBindings<{
			BINDING: {
				property: Promise<string>;
				getCounter(): Promise<{ increment(): Promise<number> }> & {
					increment(): Promise<number>;
				};
				callback(fn: (value: string) => string): Promise<string>;
				increment(counter: { increment(): Promise<number> }): Promise<number>;
				text(response: object): Promise<string>;
				header(headers: globalThis.Headers): Promise<string | null>;
				colo(request: Request): Promise<string>;
				cache(request: globalThis.Request): Promise<string>;
			};
		}>();
		// Service bindings aren't functions, like in `workerd`, and are reused
		expect(typeof BINDING).toBe("object");
		expect((await mf.getBindings()).BINDING).toBe(BINDING);
		expect("property" in BINDING).toBe(true);
		expect(`${BINDING}`).toBe("[object Object]");
		expect(
			JSON.stringify({ service: BINDING, method: BINDING.getCounter })
		).toBe('{"service":{}}');
		expect((BINDING as Partial<Disposable>)[Symbol.dispose]).toBeUndefined();
		expect(await BINDING.property).toBe("value");
		expect(await BINDING.getCounter().increment()).toBe(1);
		expect(await BINDING.callback((value) => value.toUpperCase())).toBe(
			"called with ARG"
		);
		expect(await BINDING.increment({ increment: async () => 42 })).toBe(42);

		// Returned stubs can be passed back, and still used afterwards
		const counter = await BINDING.getCounter();
		expect(await BINDING.increment(counter)).toBe(1);
		expect(await counter.increment()).toBe(2);
		// Miniflare's `Request`, `Response` and `Headers` can be sent
		expect(await BINDING.text(new Response("body"))).toBe("body");
		// So can Node's, including subclasses Cap'n Web can't serialise itself
		class AppHeaders extends globalThis.Headers {}
		expect(await BINDING.header(new AppHeaders({ "x-test": "value" }))).toBe(
			"value"
		);
		class AppRequest extends globalThis.Request {}
		const keepalive = new AppRequest("http://x", {
			method: "POST",
			body: "body",
			keepalive: true,
		});
		expect(await BINDING.text(keepalive)).toBe("body");
		const noStore = new globalThis.Request("http://x", { cache: "no-store" });
		expect(await BINDING.cache(noStore)).toBe("no-store");
		const noCache = new globalThis.Request("http://x", { cache: "no-cache" });
		expect(await BINDING.cache(noCache)).toBe("no-cache");
		expect(
			await BINDING.colo(new Request("http://x", { cf: { colo: "LHR" } }))
		).toBe("LHR");
		// `Blob#slice()` returns a `Blob` subclass in Node.js 22
		expect(await BINDING.text(new Blob(["abc"]).slice(1))).toBe("bc");

		// Like `workerd`, values that can't be sent throw when calling
		const caches = await mf.getCaches();
		expect(() => BINDING.text(caches)).toThrow(
			'Could not serialize object of type "CacheStorage"'
		);
		const reload = new globalThis.Request("http://x", { cache: "reload" });
		expect(() => BINDING.cache(reload)).toThrow("Unsupported cache mode");
		const redirect = new globalThis.Request("http://x", { redirect: "error" });
		expect(() => BINDING.cache(redirect)).toThrow("Invalid redirect value");
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		expect(() => BINDING.text(cyclic)).toThrow(
			"Cannot send cyclic values over Workers RPC"
		);
	});

	test("limits inline Workers RPC arguments and splits large stream chunks", async ({
		expect,
	}) => {
		const opts = rpcWorkerOptions(`
			import { WorkerEntrypoint } from "cloudflare:workers";
			export default class extends WorkerEntrypoint {
				size(value) { return value.length ?? value.size; }
				async streamSize(stream) {
					return (await new Response(stream).arrayBuffer()).byteLength;
				}
				async bodySize(response) { return (await response.arrayBuffer()).byteLength; }
			}
		`);
		const mf = new Miniflare(opts);
		useDispose(mf);

		const { BINDING } = await mf.getBindings<{
			BINDING: {
				size(
					value: Uint8Array | number[] | Blob,
					...rest: unknown[]
				): Promise<number>;
				streamSize(stream: ReadableStream, ...rest: unknown[]): Promise<number>;
				bodySize(body: Response | globalThis.Request): Promise<number>;
			};
		}>();
		// Base64 encoded, this is over 32 MiB. Like other values that can't be
		// sent, this throws when calling.
		expect(() => BINDING.size(new Uint8Array(25 * 1024 * 1024))).toThrow(
			RangeError
		);
		// Numbers and structure count towards the limit too
		expect(() => BINDING.size(new Array(5_000_000).fill(123456))).toThrow(
			RangeError
		);
		// Rejected before it was sent, so the session is still usable
		expect(await BINDING.size(new Uint8Array(1))).toBe(1);
		// Streams' chunks are sent in separate messages, and large ones are split
		const streamSize = 30 * 1024 * 1024;
		const stream = new Blob([new Uint8Array(streamSize)]).stream();
		expect(await BINDING.streamSize(stream)).toBe(streamSize);
		// Including bodies, which Node.js reads in one chunk here
		const body = new Uint8Array(streamSize);
		expect(await BINDING.bodySize(new Response(body))).toBe(streamSize);
		const request = new globalThis.Request("http://x", {
			method: "POST",
			body,
		});
		expect(await BINDING.bodySize(request)).toBe(streamSize);
		// Like in `workerd`, blobs count towards the limit, but their chunks are
		// split too
		const blob = new Blob([new Uint8Array(streamSize)]);
		expect(await BINDING.size(blob)).toBe(streamSize);
		const metadata = "x".repeat(2 * 1024 * 1024);
		expect(() =>
			BINDING.size(blob, new Request("http://x", { cf: { metadata } }))
		).toThrow(RangeError);
		expect(() =>
			BINDING.size(
				blob,
				new Response(null, { headers: { "x-large": metadata } })
			)
		).toThrow(RangeError);
		expect(() => BINDING.size(blob, new Array(100_000))).toThrow(RangeError);
		const largeBlob = new Blob([new Uint8Array(33 * 1024 * 1024)]);
		expect(() => BINDING.size(largeBlob)).toThrow(RangeError);
		// Rejected calls don't lock stream arguments, so they can be retried
		const retried = new Blob(["abc"]).stream();
		expect(() =>
			BINDING.streamSize(retried, new Array(5_000_000).fill(123456))
		).toThrow(RangeError);
		expect(await BINDING.streamSize(retried)).toBe(3);
		// Locked streams are rejected, rather than sent without data
		const locked = new Blob(["abc"]).stream();
		locked.getReader();
		expect(() => BINDING.streamSize(locked)).toThrow(TypeError);
		const shared = new Response("abc");
		assert(shared.body);
		const streamArg = shared.body;
		expect(() => BINDING.streamSize(streamArg, shared)).toThrow(
			"Cannot send the same ReadableStream more than once"
		);
		expect(await BINDING.bodySize(shared)).toBe(3);
	});

	test("rejects pending and previously awaited Workers RPC results once poisoned", async ({
		expect,
	}) => {
		const opts = rpcWorkerOptions(`
			import { WorkerEntrypoint } from "cloudflare:workers";
			export default class extends WorkerEntrypoint {
				ping() { return "pong"; }
			}
		`);
		const mf = new Miniflare(opts);
		useDispose(mf);

		const { BINDING } = await mf.getBindings<{
			BINDING: { ping(): Promise<string> };
		}>();
		const settled = BINDING.ping();
		expect(await settled).toBe("pong");
		const pending = BINDING.ping();
		await mf.setOptions(opts);
		// Use `then()` directly, as `expect().rejects` calls functions, and Workers
		// RPC results are callable
		await expect(pending.then()).rejects.toThrow(
			"Attempted to use poisoned stub"
		);
		await expect(settled.then()).rejects.toThrow(
			"Attempted to use poisoned stub"
		);
	});

	test("recovers service bindings and RPC stubs from native methods after a disconnect", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`
							import { WorkflowEntrypoint, WorkerEntrypoint } from "cloudflare:workers";
							export class MyWorkflow extends WorkflowEntrypoint {
								async run() { return "done"; }
							}
							export default class extends WorkerEntrypoint {
								async callback(fn) { return (await fn()).length; }
							}
						`),
						env: {
							BINDING: { type: "worker", worker: "" },
							WORKFLOW: {
								type: "workflow",
								name: "WORKFLOW",
								worker: "",
								exportName: "MyWorkflow",
							},
						},
					},
				},
			],
		});
		useDispose(mf);

		const { BINDING, WORKFLOW } = await mf.getBindings<{
			BINDING: { callback(fn: () => string): Promise<number> };
			WORKFLOW: {
				unsafeGetInstanceModifier(
					id: string
				): Promise<{ disableSleeps(): Promise<void> }>;
			};
		}>();
		// The modifier is an `RpcStub`, which must be returned without calling it
		const modifier = await WORKFLOW.unsafeGetInstanceModifier("id");
		await expect(modifier.disableSleeps()).resolves.toBeUndefined();

		// Callback results can't be checked before they're sent, so `workerd`
		// closes the session. Bindings get a new one on their next use.
		const large = "x".repeat(40 * 1024 * 1024);
		await expect(BINDING.callback(() => large).then()).rejects.toThrow();
		expect(await BINDING.callback(() => "ok")).toBe(2);
		await expect(modifier.disableSleeps()).resolves.toBeUndefined();
	});

	test("preserves original URL for service binding fetch", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: {
							CUSTOM: {
								type: "fetcher",
								handler(request) {
									return new Response(request.url);
								},
							},
						},
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const { CUSTOM } = await mf.getBindings<{
			CUSTOM: ReplaceWorkersTypes<Fetcher>;
		}>();

		const url = "https://placeholder/path?query=value";
		const res = await CUSTOM.fetch(url);
		expect(await res.text()).toBe(url);
	});

	test("supports serialising multiple ReadableStreams, Blobs and Files", async ({
		expect,
	}) => {
		// For testing proxy client serialisation, use a wrapped binding inside an
		// unsafe binding. This is just an echo module that just returns its arguments
		// (see the `echo-plugin` fixture).
		const echoPlugin = path.resolve(EXPORTED_FIXTURES, "echo-plugin/index.js");
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "entry",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(""),
						env: {
							IDENTITY: {
								type: "unsafe:wrapped",
								dev: {
									plugin: { package: echoPlugin, name: "echo-plugin" },
									options: {},
								},
							},
						},
					},
				},
			],
		});
		useDispose(mf);

		const client = await mf._getProxyClient();
		const IDENTITY = client.env[
			"MINIFLARE_PROXY:echo-plugin:entry:IDENTITY"
		] as {
			asyncIdentity<Args extends any[]>(...args: Args): Promise<Args>;
		};

		// Test serialising multiple ReadableStreams
		const streamResult = await IDENTITY.asyncIdentity(
			new Blob(["hello"]).stream(),
			new Blob(["abc"]).stream(),
			new Blob(["123"]).stream()
		);
		const streamTexts = await Promise.all(streamResult.map(text));
		expect(streamTexts).toEqual(["hello", "abc", "123"]);

		// Test serialising single Blob
		const [blobResult] = await IDENTITY.asyncIdentity(
			new Blob(["xyz"], { type: "text/plain" })
		);
		expect(blobResult.type).toBe("text/plain");
		expect(await blobResult.text()).toBe("xyz");

		// Test serialising ReadableStream, Blob and File
		const allResult = await IDENTITY.asyncIdentity(
			new Blob(["no type"]),
			new Blob(["stream"]).stream(),
			new File(["text file"], "text.txt", {
				type: "text/plain",
				lastModified: 1000,
			})
		);
		expect(allResult[0]).not.toBeInstanceOf(File);
		expect(allResult[0]).toBeInstanceOf(Blob);
		expect(await allResult[0].text()).toBe("no type");
		expect(allResult[1]).toBeInstanceOf(ReadableStream);
		expect(await text(allResult[1])).toBe("stream");
		expect(allResult[2]).toBeInstanceOf(File);
		expect(allResult[2].type).toBe("text/plain");
		expect(allResult[2].lastModified).toBe(1000);
		expect(await allResult[2].text()).toBe("text file");
	});

	test("poisons dependent proxies after setOptions()/dispose()", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		let disposed = false;
		onTestFinished(() => {
			if (!disposed) {
				return mf.dispose();
			}
		});
		let caches = await mf.getCaches();
		let defaultCache = caches.default;
		let namedCache = await caches.open("name");

		const key = "http://localhost";
		await defaultCache.match(key);

		await mf.setOptions({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});

		const error = new Error(
			"Attempted to use poisoned stub. Stubs to runtime objects must be re-created after calling `Miniflare#setOptions()` or `Miniflare#dispose()`."
		);
		expect(() => caches.default).toThrow(error);
		expect(() => defaultCache.match(key)).toThrow(error);
		expect(() => namedCache.match(key)).toThrow(error);

		caches = await mf.getCaches();
		defaultCache = caches.default;
		namedCache = await caches.open("name");

		await defaultCache.match(key);

		await mf.dispose();
		disposed = true;
		expect(() => caches.default).toThrow(error);
		expect(() => defaultCache.match(key)).toThrow(error);
		expect(() => namedCache.match(key)).toThrow(error);
	});
	test("rejects getters disposed while the synchronous worker starts", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		await mf.ready;
		const rejected = expect(mf.getCaches()).rejects.toMatchObject({
			code: "ERR_DISPOSED",
		});
		// Let getCaches() get past `ready` and start the worker before disposing
		await new Promise((resolve) => setImmediate(resolve));
		await mf.dispose();
		await rejected;
	});
	test("logging proxies provides useful information", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const caches = await mf.getCaches();
		const inspectOpts: util.InspectOptions = { colors: false };
		expect(util.inspect(caches, inspectOpts)).toBe(
			"ProxyStub { name: 'CacheStorage', poisoned: false }"
		);
		expect(util.inspect(caches.open, inspectOpts)).toBe("[Function: open]");
	});

	test("stack traces don't include internal implementation", async ({
		expect,
	}) => {
		function hasStack(value: unknown): value is { stack: string } {
			return (
				typeof value === "object" &&
				value !== null &&
				"stack" in value &&
				typeof value.stack === "string"
			);
		}

		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						// Asynchronous functions must reject rather than throw. This was
						// gated behind the `capture_async_api_throws` flag, which became the
						// default as of 2022-10-31 (before this compatibility date), so the
						// flag is no longer needed:
						// https://developers.cloudflare.com/workers/configuration/compatibility-dates/#do-not-throw-from-async-functions
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`export class DurableObject {}
    export default {
      fetch() { return new Response(null, { status: 404 }); }
    }`),
						env: {
							OBJECT: {
								type: "durable-object",
								worker: "",
								exportName: "DurableObject",
							},
						},
						exports: {
							DurableObject: { type: "durable-object", storage: "sqlite" },
						},
					},
				},
			],
		});
		useDispose(mf);

		const ns = await mf.getDurableObjectNamespace("OBJECT");
		const caches = await mf.getCaches();

		const stub = ns.get(ns.idFromName("name")) as unknown as {
			missing(): Promise<void>;
		};

		function checkStack(caller: string) {
			return (error: unknown) => {
				assert(hasStack(error));
				expect(error.stack).toContain(caller);
				expect(error.stack).not.toMatch(/ProxyStubHandler|RpcProxyHandler/);
				return true;
			};
		}

		function syncUserFunction() {
			ns.idFromString("bad id");
		}
		async function asyncUserFunction() {
			await caches.default.match("bad url");
		}
		async function rpcUserFunction() {
			await stub.missing();
		}

		assert.throws(syncUserFunction, checkStack(syncUserFunction.name));
		await assert.rejects(asyncUserFunction, checkStack(asyncUserFunction.name));
		await assert.rejects(rpcUserFunction, checkStack(rpcUserFunction.name));
	});
	test("can access ReadableStream property multiple times", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const bucket = await mf.getR2Bucket("BUCKET");
		await bucket.put("key", "value");
		const objectBody = await bucket.get("key");
		assert(objectBody != null);
		expect(objectBody.body).not.toBe(null); // 1st access
		expect(await text(objectBody.body)).toBe("value"); // 2nd access
	});
	test("returns empty ReadableStream synchronously", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const bucket = await mf.getR2Bucket("BUCKET");
		await bucket.put("key", "");
		const objectBody = await bucket.get("key");
		assert(objectBody != null);
		expect(await text(objectBody.body)).toBe(""); // Synchronous empty stream access
	});
	test("returns multiple ReadableStreams in parallel", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const logs: string[] = [];

		const bucket = await mf.getR2Bucket("BUCKET");

		const str = new Array(500000)
			.fill(null)
			.map(() => "test")
			.join("");

		const objectKeys = ["obj-1", "obj-2", "obj-3"];

		for (const objectKey of objectKeys) {
			await bucket.put(objectKey, str);
		}

		await Promise.all(
			objectKeys.map((objectKey) =>
				bucket.get(objectKey).then((obj) => readStream(objectKey, obj?.body))
			)
		);

		async function readStream(objectKey: string, stream?: ReadableStream) {
			logs.push(`[${objectKey}] stream start`);
			if (!stream) {
				return;
			}
			await stream.pipeTo(
				new WritableStream({
					write(_chunk) {
						logs.push(`[${objectKey}] stream chunk`);
					},
					close() {
						logs.push(`[${objectKey}] stream close`);
					},
				})
			);
			logs.push(`[${objectKey}] stream end`);
		}

		for (const objectKey of objectKeys) {
			expect(logs.includes(`[${objectKey}] stream start`)).toBe(true);
			expect(logs.includes(`[${objectKey}] stream chunk`)).toBe(true);
			expect(logs.includes(`[${objectKey}] stream close`)).toBe(true);
			expect(logs.includes(`[${objectKey}] stream end`)).toBe(true);
		}
	});

	test("puts R2ObjectBody#body back to R2", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const bucket = await mf.getR2Bucket("BUCKET");
		const value = "value".repeat(100_000);
		await bucket.put("source", value);
		await bucket.put("empty-source", "");

		const source = await bucket.get("source");
		assert(source != null);
		await bucket.put("copy", source.body);
		const copy = await bucket.get("copy");
		assert(copy != null);
		expect(await text(copy.body)).toBe(value);

		const emptySource = await bucket.get("empty-source");
		assert(emptySource != null);
		await bucket.put("empty-copy", emptySource.body);
		const emptyCopy = await bucket.get("empty-copy");
		assert(emptyCopy != null);
		expect(await text(emptyCopy.body)).toBe("");

		// Check errors thrown before the stream is consumed are still propagated
		const unread = await bucket.get("source");
		assert(unread != null);
		await expect(bucket.put("x".repeat(1025), unread.body)).rejects.toThrow(
			"put: The specified object name is not valid. (10020)"
		);
	});

	test("puts R2ObjectBody#body to R2 in another instance", async ({
		expect,
	}) => {
		const opts = {
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		} satisfies ConstructorParameters<typeof Miniflare>[0];
		const sourceMf = new Miniflare(opts);
		useDispose(sourceMf);
		const destinationMf = new Miniflare(opts);
		useDispose(destinationMf);

		const sourceBucket = await sourceMf.getR2Bucket("BUCKET");
		const destinationBucket = await destinationMf.getR2Bucket("BUCKET");
		await sourceBucket.put("key", "value");
		const source = await sourceBucket.get("key");
		assert(source != null);
		await destinationBucket.put("key", source.body);
		const copy = await destinationBucket.get("key");
		assert(copy != null);
		expect(await text(copy.body)).toBe("value");
	});

	test("puts R2ObjectBody#body from another copy of Miniflare to R2", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		// Simulate a body returned by a separately loaded copy of Miniflare,
		// which can only share the length through the global symbol registry
		const value = "value";
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(value));
				controller.close();
			},
		});
		Object.defineProperty(body, Symbol.for("miniflare.kStreamLength"), {
			value: value.length,
		});

		const bucket = await mf.getR2Bucket("BUCKET");
		await bucket.put("key", body);
		const copy = await bucket.get("key");
		assert(copy != null);
		expect(await text(copy.body)).toBe(value);
	});

	test("can `JSON.stringify()` proxies", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { BUCKET: { type: "r2", name: "BUCKET" } },
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);

		const bucket = await mf.getR2Bucket("BUCKET");
		const object = await bucket.put("key", "value");
		assert(object !== null);
		expect(Object.getPrototypeOf(object)).toBe(null);
		const plainObject = JSON.parse(JSON.stringify(object));
		expect(plainObject).toEqual({
			checksums: {
				md5: "2063c1608d6e0baf80249c42e2be5804",
			},
			customMetadata: {},
			etag: "2063c1608d6e0baf80249c42e2be5804",
			httpEtag: '"2063c1608d6e0baf80249c42e2be5804"',
			httpMetadata: {},
			key: "key",
			size: 5,
			uploaded: object.uploaded.toISOString(),
			storageClass: "",
			version: object.version,
		});
	});

	test("Durable Object stub.fetch accepts Node global Request", async ({
		expect,
	}) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "entry",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(
							"export default { fetch() { return new Response(null, { status: 404 }); } }"
						),
						env: {
							OBJECT: {
								type: "durable-object",
								worker: "do-worker",
								exportName: "TestObject",
							},
						},
					},
				},
				{
					config: {
						name: "do-worker",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`export class TestObject {
  async fetch(request) {
    return Response.json(
      {
        url: request.url,
        method: request.method,
        header:
          request.headers.get("X-Test") ??
          request.headers.get("Content-Language"),
        body: await request.text(),
      },
      { headers: { "X-Cf-Colo": request.cf?.colo ?? "" } }
    );
  }
}`),
						exports: {
							TestObject: { type: "durable-object", storage: "sqlite" },
						},
					},
				},
			],
		});
		useDispose(mf);

		const ns = await mf.getDurableObjectNamespace("OBJECT", "entry");
		const stub = ns.get(ns.idFromName("test"));
		type GlobalRequestInit = NonNullable<
			ConstructorParameters<typeof globalThis.Request>[1]
		> &
			Pick<MiniflareRequestInit, "cf">;
		const proxyFetch = stub.fetch as unknown as (
			input: globalThis.Request,
			init?: GlobalRequestInit
		) => Promise<Response>;
		async function fetchDetails(
			input: globalThis.Request,
			init?: GlobalRequestInit
		) {
			const response = await proxyFetch(input, init);
			expect(response.status).toBe(200);
			return response.json();
		}

		const globalRequest = new globalThis.Request(
			"https://example.com/from-global"
		);
		expect(globalRequest).not.toBeInstanceOf(Request);
		expect(await fetchDetails(globalRequest)).toEqual({
			url: "https://example.com/from-global",
			method: "GET",
			header: null,
			body: "",
		});

		for (const [path, requestInit] of [
			["keepalive", { method: "POST", body: "keepalive", keepalive: true }],
			[
				"no-cors",
				{ method: "POST", body: "no-cors", mode: "no-cors" as const },
			],
		] as const) {
			const request = new globalThis.Request(`https://example.com/${path}`, {
				...requestInit,
				headers:
					path === "no-cors"
						? { "Content-Language": path }
						: { "X-Test": path },
			});
			expect(await fetchDetails(request)).toEqual({
				url: `https://example.com/${path}`,
				method: "POST",
				header: path,
				body: path,
			});
		}

		for (const init of [
			{ method: undefined },
			{ headers: undefined },
			{ body: undefined },
			{ body: null },
		]) {
			const request = new globalThis.Request(
				"https://example.com/undefined-init",
				{
					method: "POST",
					headers: { "X-Test": "original" },
					body: "original",
				}
			);
			expect(await fetchDetails(request, init)).toEqual({
				url: "https://example.com/undefined-init",
				method: "POST",
				header: "original",
				body: "original",
			});
		}

		const original = new globalThis.Request("https://example.com/overrides", {
			method: "POST",
			headers: { "X-Test": "original" },
			body: "original",
		});
		expect(
			await fetchDetails(original, {
				method: "PUT",
				headers: { "X-Test": "override" },
				body: "override",
			})
		).toEqual({
			url: "https://example.com/overrides",
			method: "PUT",
			header: "override",
			body: "override",
		});

		const cfResponse = await proxyFetch(
			new globalThis.Request("https://example.com/cf"),
			{ cf: { colo: "GLOBAL_REQUEST" } }
		);
		expect(cfResponse.headers.get("X-Cf-Colo")).toBe("GLOBAL_REQUEST");
		await cfResponse.text();
	});

	test("ProxyServer: prevents unauthorised access", async ({ expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: nullScript },
				},
			],
		});
		useDispose(mf);
		const url = await mf.ready;
		const proxyUrl = new URL(CorePaths.PLATFORM_PROXY, url);

		// Check validates `Host` header
		const statusPromise = new DeferredPromise<number>();
		const req = http.get(
			proxyUrl,
			{ setHost: false, headers: { "MF-Op": "GET", Host: "localhost" } },
			(res) => statusPromise.resolve(res.statusCode ?? 0)
		);
		req.on("error", (error) => statusPromise.reject(error));
		expect(await statusPromise).toBe(401);

		// Check validates `MF-Op-Secret` header
		let res = await fetch(proxyUrl, {
			headers: { "MF-Op": "GET" }, // (missing)
		});
		expect(res.status).toBe(401);
		await res.arrayBuffer(); // (drain)
		res = await fetch(proxyUrl, {
			headers: { "MF-Op": "GET", "MF-Op-Secret": "aaaa" }, // (too short)
		});
		expect(res.status).toBe(401);
		await res.arrayBuffer(); // (drain)
		res = await fetch(proxyUrl, {
			headers: { "MF-Op": "GET", "MF-Op-Secret": "a".repeat(32) }, // (wrong)
		});
		expect(res.status).toBe(401);
		await res.arrayBuffer(); // (drain)

		// Check requests to proxy path without MF-Op header return 400
		res = await fetch(proxyUrl);
		expect(res.status).toBe(400);
		await res.arrayBuffer(); // (drain)
	});
});
