// noinspection TypeScriptValidateJSTypes

import assert from "node:assert";
import childProcess from "node:child_process";
import diagnosticsChannel from "node:diagnostics_channel";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import { createSecureServer } from "node:http2";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { json, text } from "node:stream/consumers";
import util from "node:util";
import { NODEJS_COMPAT_DEFAULT_ON_DATE } from "@cloudflare/workers-utils";
import {
	_transformsForContentEncodingAndContentType,
	DeferredPromise,
	fetch,
	kCurrentWorker,
	Log,
	LogLevel,
	Miniflare,
	MiniflareCoreError,
	Request,
	Response,
	viewToBuffer,
} from "miniflare";
import { afterEach, test, vi } from "vitest";
import { WebSocketServer } from "ws";
import { CERT, KEY } from "../src/http/cert";
import { assertIsV2ModuleFallbackProtocol } from "../src/plugins/core/module-fallback";
import { MAX_EMAIL_BODY_BYTES } from "../src/workers/email/capture";
import {
	FIXTURES_PATH,
	singleModuleManifest,
	TestLog,
	useCwd,
	useDispose,
	useServer,
	useTmp,
	utf8Encode,
} from "./test-shared";
import type {
	D1Database,
	DurableObjectNamespace,
	Fetcher,
	KVNamespace,
	Queue,
	R2Bucket,
} from "@cloudflare/workers-types/experimental";
import type {
	MessageEvent,
	MiniflareOptions,
	ReplaceWorkersTypes,
	Worker_Module,
} from "miniflare";
import type { AddressInfo } from "node:net";
import type { Writable } from "node:stream";
import type {
	CloseEvent as StandardCloseEvent,
	MessageEvent as StandardMessageEvent,
} from "ws";

// (base64 encoded module containing a single `add(i32, i32): i32` export)
const ADD_WASM_MODULE = Buffer.from(
	"AGFzbQEAAAABBwFgAn9/AX8DAgEABwcBA2FkZAAACgkBBwAgACABagsACgRuYW1lAgMBAAA=",
	"base64"
);

afterEach(() => {
	vi.unstubAllEnvs();
});

test("Miniflare: validates options", async ({ expect }) => {
	// Check empty workers array rejected
	expect(() => new Miniflare({ workers: [] })).toThrow(
		new MiniflareCoreError("ERR_NO_WORKERS", "No workers defined")
	);

	// Check workers with the same name rejected
	expect(
		() =>
			new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-05-01",
						},
					},
					{
						config: {
							name: "",
							compatibilityDate: "2025-05-01",
						},
					},
				],
			})
	).toThrow(
		new MiniflareCoreError(
			"ERR_DUPLICATE_NAME",
			"Multiple workers defined without a `name`"
		)
	);
	expect(
		() =>
			new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-05-01",
						},
					},
					{
						config: {
							name: "a",
							compatibilityDate: "2025-05-01",
						},
					},
					{
						config: {
							name: "b",
							compatibilityDate: "2025-05-01",
						},
					},
					{
						config: {
							name: "a",
							compatibilityDate: "2025-05-01",
						},
					},
				],
			})
	).toThrow(
		new MiniflareCoreError(
			"ERR_DUPLICATE_NAME",
			'Multiple workers defined with the same `name`: "a"'
		)
	);

	// Check throws validation error with incorrect options
	let error: MiniflareCoreError | undefined = undefined;
	try {
		new Miniflare({
			workers: [
				{
					config: {
						// @ts-expect-error intentionally testing incorrect types
						name: 42,
						compatibilityDate: "2025-05-01",
					},
				},
			],
		});
	} catch (e) {
		error = e as MiniflareCoreError;
	}
	expect(error).toBeInstanceOf(MiniflareCoreError);
	expect(error?.code).toEqual("ERR_VALIDATION");
	expect(error?.message).toEqual(
		`Unexpected options passed to \`new Miniflare()\` constructor:
✖ Invalid input: expected string, received number
  → at workers[0].config.name`
	);

	// Check throws validation error with primitive option
	error = undefined;
	try {
		// @ts-expect-error intentionally testing incorrect types
		new Miniflare("addEventListener(...)");
	} catch (e) {
		error = e as MiniflareCoreError;
	}
	expect(error).toBeInstanceOf(MiniflareCoreError);
	expect(error?.code).toEqual("ERR_VALIDATION");
	expect(error?.message).toEqual(
		`Unexpected options passed to \`new Miniflare()\` constructor:
✖ Invalid input: expected object, received string`
	);
});

test("Miniflare: accepts mixed r2Buckets record", () => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
					env: {
						LOCAL_BUCKET: { type: "r2", name: "local-bucket" },
						REMOTE_BUCKET: { type: "r2", name: "remote-bucket" },
					},
				},
			},
		],
	});
	useDispose(mf);
});

test("Miniflare: accepts mixed kvNamespaces record", () => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
					env: {
						LOCAL_NS: { type: "kv", id: "local-ns" },
						REMOTE_NS: { type: "kv", id: "remote-ns" },
					},
				},
			},
		],
	});
	useDispose(mf);
});

test("Miniflare: accepts mixed d1Databases record", () => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
					env: {
						LOCAL_DB: { type: "d1", id: "local-db" },
						REMOTE_DB: { type: "d1", id: "remote-db" },
					},
				},
			},
		],
	});
	useDispose(mf);
});

test("Miniflare: accepts mixed pipelines record", () => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
					env: {
						LOCAL_PIPELINE: { type: "pipeline", streamId: "local-pipeline" },
						REMOTE_PIPELINE: { type: "pipeline", streamId: "remote-pipeline" },
					},
				},
			},
		],
	});
	useDispose(mf);
});
test("Miniflare: ready returns copy of entry URL", async ({ expect }) => {
	const mf = new Miniflare({
		port: 0,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
				},
			},
		],
	});
	useDispose(mf);

	const url1 = await mf.ready;
	url1.protocol = "ws:";
	const url2 = await mf.ready;
	expect(url1).not.toBe(url2);
	expect(url2.protocol).toBe("http:");
});

test("Miniflare: setOptions: can update host/port", async ({ expect }) => {
	const opts: MiniflareOptions = {
		port: 0,
		inspectorPort: 0,
		workers: [
			{
				config: { name: "", compatibilityDate: "2025-05-01" },
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
			event.respondWith(new Response("<p>👋</p>", {
				headers: { "Content-Type": "text/html;charset=utf-8" }
			}));
		})`,
				},
			},
		],
	};
	const mf = new Miniflare(opts);
	useDispose(mf);

	async function getState() {
		const url = await mf.ready;
		const inspectorUrl = await mf.getInspectorURL();
		return { url, inspectorUrl };
	}

	const state1 = await getState();
	opts.host = "0.0.0.0";
	await mf.setOptions(opts);
	const state2 = await getState();

	// Make sure ports were reused when `port: 0` passed to `setOptions()`
	expect(state1.url.port).not.toBe("0");
	expect(state1.url.port).toBe(state2.url.port);
	expect(state1.inspectorUrl.port).not.toBe("0");
	expect(state1.inspectorUrl.port).toBe(state2.inspectorUrl.port);

	// Make sure setting port to `undefined` always gives a new port
	opts.port = undefined;
	await mf.setOptions(opts);
	const state3 = await getState();
	expect(state3.url.port).not.toBe("0");
	expect(state1.url.port).not.toBe(state3.url.port);
});

const interfaces = os.networkInterfaces();
const localInterface = (interfaces["en0"] ?? interfaces["eth0"])?.find(
	({ family }) => family === "IPv4"
);
(localInterface === undefined ? test.skip : test)(
	"Miniflare: can use local network address as host",
	async ({ expect }) => {
		assert(localInterface !== undefined);
		const mf = new Miniflare({
			host: localInterface.address,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(
							`export default { fetch(request, env) { return env.SERVICE.fetch(request); } }`
						),
						env: {
							SERVICE: {
								type: "fetcher",
								handler() {
									return new Response("body");
								},
							},
						},
					},
				},
			],
		});
		useDispose(mf);

		let res = await mf.dispatchFetch("https://example.com");
		expect(await res.text()).toBe("body");

		const worker = await mf.getWorker();
		res = await worker.fetch("https://example.com");
		expect(await res.text()).toBe("body");
	}
);

test("Miniflare: can use localhost as host", async ({ expect }) => {
	const mf = new Miniflare({
		host: "localhost",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request, env) { return env.SERVICE.fetch(request); } }`
					),
					env: {
						SERVICE: {
							type: "fetcher",
							handler() {
								return new Response("body");
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	const url = await mf.ready;
	expect(url.hostname).toBe("localhost");

	let res = await mf.dispatchFetch("https://example.com");
	expect(await res.text()).toBe("body");

	const worker = await mf.getWorker();
	res = await worker.fetch("https://example.com");
	expect(await res.text()).toBe("body");
});

test("Miniflare: replaces loopback startup error handler with persistent error logging", async ({
	expect,
	onTestFinished,
}) => {
	const createServer = vi.spyOn(http, "createServer");
	onTestFinished(() => createServer.mockRestore());
	const log = new Log(LogLevel.ERROR);
	const logWithLevel = vi
		.spyOn(log, "logWithLevel")
		.mockImplementation(() => {});
	onTestFinished(() => logWithLevel.mockRestore());

	const mf = new Miniflare({
		log,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-04",
					manifest: singleModuleManifest(
						`export default { fetch() { return new Response("ok"); } }`
					),
				},
			},
		],
	});
	useDispose(mf);

	const ready = await mf.ready;
	logWithLevel.mockClear();

	expect(createServer).toHaveBeenCalledOnce();
	const server = createServer.mock.results[0].value;
	for (const message of ["First loopback error", "Second loopback error"]) {
		expect(() => server.emit("error", new Error(message))).not.toThrow();
		expect(logWithLevel).toHaveBeenLastCalledWith(
			LogLevel.ERROR,
			expect.stringContaining(message)
		);
		expect(server.listenerCount("error")).toBe(1);
	}
	expect(logWithLevel).toHaveBeenCalledTimes(2);
	expect(await mf.ready).toEqual(ready);
	expect(await (await mf.dispatchFetch("http://localhost/")).text()).toBe("ok");
});

test("Miniflare: rejects ready with ERR_ADDRESS_IN_USE when the port is taken", async ({
	expect,
	onTestFinished,
}) => {
	const taken = net.createServer();
	await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => void taken.close());
	const { port } = taken.address() as AddressInfo;

	const mf = new Miniflare({
		host: "127.0.0.1",
		port,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-04",
					manifest: singleModuleManifest(
						`export default { fetch() { return new Response("ok"); } }`
					),
				},
			},
		],
	});
	onTestFinished(() => mf.dispose().catch(() => {}));

	// Whether the message names the address depends on the workerd version.
	await expect(mf.ready).rejects.toMatchObject({
		code: "ERR_ADDRESS_IN_USE",
	});
});

test("Miniflare: rejects ready when loopback server cannot bind", async ({
	expect,
	onTestFinished,
}) => {
	const createServer = vi.spyOn(http, "createServer");
	const close = vi.spyOn(http.Server.prototype, "close");
	onTestFinished(() => {
		createServer.mockRestore();
		close.mockRestore();
	});

	const mf = new Miniflare({
		host: "192.0.2.1",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-04",
					manifest: singleModuleManifest(
						`export default { fetch() { return new Response("ok"); } }`
					),
				},
			},
		],
	});

	await expect(mf.ready).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });
	expect(createServer).toHaveBeenCalledOnce();
	const server = createServer.mock.results[0].value;
	expect(close.mock.instances).toContain(server);
	expect(server.listening).toBe(false);
	await expect(mf.dispose()).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });
});

test("Miniflare: setOptions: recovers after loopback bind failure", async ({
	expect,
}) => {
	const worker = {
		config: {
			name: "",
			compatibilityDate: "2026-09-04",
			manifest: singleModuleManifest(
				`export default { fetch() { return new Response("ok"); } }`
			),
		},
	};
	const mf = new Miniflare({ host: "127.0.0.1", workers: [worker] });
	useDispose(mf);

	await mf.ready;

	await expect(
		mf.setOptions({ host: "192.0.2.1", workers: [worker] })
	).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });

	await mf.setOptions({ host: "127.0.0.1", workers: [worker] });

	const res = await mf.dispatchFetch("https://example.com");
	expect(await res.text()).toBe("ok");
});

test("Miniflare: can use IPv6 loopback as host", async ({ expect }) => {
	const mf = new Miniflare({
		host: "::1",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request, env) { return env.SERVICE.fetch(request); } }`
					),
					env: {
						SERVICE: {
							type: "fetcher",
							handler() {
								return new Response("body");
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("https://example.com");
	expect(await res.text()).toBe("body");

	const worker = await mf.getWorker();
	res = await worker.fetch("https://example.com");
	expect(await res.text()).toBe("body");
});

test("Miniflare: routes to multiple workers with fallback", async ({
	expect,
}) => {
	const opts: MiniflareOptions = {
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/api" }],
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
					event.respondWith(new Response("a"));
				})`,
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/api/*" }], // Less specific than "a"'s
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
					event.respondWith(new Response("b"));
				})`,
				},
			},
		],
	};
	const mf = new Miniflare(opts);
	useDispose(mf);

	// Check "a"'s more specific route checked first
	let res = await mf.dispatchFetch("http://localhost/api");
	expect(await res.text()).toBe("a");

	// Check "b" still accessible
	res = await mf.dispatchFetch("http://localhost/api/2");
	expect(await res.text()).toBe("b");

	// Check fallback to first
	res = await mf.dispatchFetch("http://localhost/notapi");
	expect(await res.text()).toBe("a");
});

test("Miniflare: custom service using Content-Encoding header", async ({
	expect,
}) => {
	const testBody = "x".repeat(100);
	const { http } = await useServer((req, res) => {
		const testEncoding = req.headers["x-test-encoding"]?.toString();
		const contentType = "text/html"; // known content-type that will always be compressed
		const encoders = _transformsForContentEncodingAndContentType(
			testEncoding,
			contentType
		);
		let initialStream: Writable = res;
		for (let i = encoders.length - 1; i >= 0; i--) {
			encoders[i].pipe(initialStream);
			initialStream = encoders[i];
		}
		res.writeHead(200, {
			"Content-Encoding": testEncoding,
			"Content-Type": contentType,
		});
		initialStream.write(testBody);
		initialStream.end();
	});
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					// `brotli_content_encoding` became the default as of 2024-04-29
					compatibilityDate: "2025-05-01",
					env: {
						CUSTOM: {
							type: "fetcher",
							handler(request) {
								return fetch(http, request);
							},
						},
					},
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
			event.respondWith(CUSTOM.fetch(event.request));
		})`,
				},
			},
		],
	});
	useDispose(mf);

	const testEncoding = async (encoding: string) => {
		const res = await mf.dispatchFetch("http://localhost", {
			headers: {
				"Accept-Encoding": encoding,
				"X-Test-Encoding": encoding,
			},
		});
		expect(await res.text()).toBe(testBody);
		// This header is mostly just for this test -- but is an indication for anyone who wants to know if the response _was_ compressed
		// Expected the response, before decoding, to be encoded as ${encoding}
		expect(res.headers.get("MF-Content-Encoding")).toBe(encoding);
		// Ensure this header has been removed -- undici.fetch has already decoded (decompressed) the response
		// Expected Content-Encoding header to be removed
		expect(res.headers.get("Content-Encoding")).toBe(null);
	};

	await testEncoding("gzip");
	await testEncoding("deflate");
	await testEncoding("br");
	// `undici`'s `fetch()` is currently broken when `Content-Encoding` specifies
	// multiple encodings. Once https://github.com/nodejs/undici/pull/2159 is
	// released, we can re-enable this test.
	// TODO(soon): re-enable this test
	// await test("deflate, gzip");
});

test("Miniflare: negotiates acceptable encoding", async ({ expect }) => {
	const testBody = "x".repeat(100);
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					// `brotli_content_encoding` became the default as of 2024-04-29
					compatibilityDate: "2025-05-01",
					env: { TEST_BODY: { type: "text", value: testBody } },
					manifest: singleModuleManifest(`
		export default {
			async fetch(request, env, ctx) {
				const url = new URL(request.url);

				switch (url.pathname) {
					case "/": {
						return Response.json({
							AcceptEncoding: request.headers.get("Accept-Encoding"),
							clientAcceptEncoding: request.cf.clientAcceptEncoding,
						});
					}

					// Content-Encoding routes
					case "/gzip": {
						return new Response(env.TEST_BODY, {
							headers: {
								"Content-Encoding": "gzip",
							}
						});
					}
					case "/br": {
						return new Response(env.TEST_BODY, {
							headers: {
								"Content-Encoding": "br",
							}
						});
					}
					case "/deflate": {
						// workerd doesn't automatically encode "deflate"
						const response = new Response(env.TEST_BODY);
						const compressionStream = new CompressionStream("deflate");
						const compressedBody = response.body.pipeThrough(compressionStream);
						return new Response(compressedBody, {
							encodeBody: "manual",
							headers: {
								"Content-Encoding": "deflate",
							},
						});
					}

					// Content-Type routes
					case "/default-compressed": {
						return new Response(env.TEST_BODY, {
							headers: {
								"Content-Type": "text/html",
							}
						});
					}
					case "/default-uncompressed": {
						return new Response(env.TEST_BODY, {
							headers: {
								"Content-Type": "text/event-stream",
							}
						});
					}

					default: {
						return new Response(null, { status: 404 });
					}
				}
			},
		};
		`),
				},
			},
		],
	});
	useDispose(mf);

	// Using `fetch()` directly to simulate eyeball
	const url = await mf.ready;
	const gzipUrl = new URL("/gzip", url);
	const brUrl = new URL("/br", url);
	const deflateUrl = new URL("/deflate", url);
	const defaultCompressedUrl = new URL("/default-compressed", url);
	const defaultUncompressedUrl = new URL("/default-uncompressed", url);

	// https://github.com/cloudflare/workers-sdk/issues/5246
	let res = await fetch(url, {
		headers: { "Accept-Encoding": "hello" },
	});
	expect(await res.json()).toEqual({
		AcceptEncoding: "br, gzip",
		clientAcceptEncoding: "hello",
	});
	res = await fetch(url, {
		headers: { "Accept-Encoding": "identity" },
	});
	expect(await res.json()).toEqual({
		AcceptEncoding: "br, gzip",
		clientAcceptEncoding: "identity",
	});

	// Check all encodings supported
	res = await fetch(gzipUrl);
	expect(await res.text()).toBe(testBody);
	res = await fetch(brUrl);
	expect(await res.text()).toBe(testBody);
	res = await fetch(deflateUrl);
	expect(await res.text()).toBe(testBody);

	// Check with `Accept-Encoding: gzip`
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "gzip" } });
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);
	res = await fetch(brUrl, { headers: { "Accept-Encoding": "gzip" } });
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);
	// "deflate" isn't an accepted encoding inside Workers, so returned as is
	res = await fetch(deflateUrl, { headers: { "Accept-Encoding": "gzip" } });
	expect(res.headers.get("Content-Encoding")).toBe("deflate");
	expect(await res.text()).toBe(testBody);

	// Check with `Accept-Encoding: br`
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "br" } });
	expect(res.headers.get("Content-Encoding")).toBe("br");
	expect(await res.text()).toBe(testBody);
	res = await fetch(brUrl, { headers: { "Accept-Encoding": "br" } });
	expect(res.headers.get("Content-Encoding")).toBe("br");
	expect(await res.text()).toBe(testBody);
	// "deflate" isn't an accepted encoding inside Workers, so returned as is
	res = await fetch(deflateUrl, { headers: { "Accept-Encoding": "br" } });
	expect(res.headers.get("Content-Encoding")).toBe("deflate");
	expect(await res.text()).toBe(testBody);

	// Check with mixed `Accept-Encoding`
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "gzip, br" } });
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "br, gzip" } });
	expect(res.headers.get("Content-Encoding")).toBe("br");
	expect(await res.text()).toBe(testBody);
	res = await fetch(gzipUrl, {
		headers: { "Accept-Encoding": "br;q=0.5, gzip" },
	});
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);

	// Check empty `Accept-Encoding`
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "" } });
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);

	// Check identity encoding
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "identity" } });
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(await res.text()).toBe(testBody);
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "*" } });
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(await res.text()).toBe(testBody);
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "zstd, *" } });
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(await res.text()).toBe(testBody);
	res = await fetch(gzipUrl, {
		headers: { "Accept-Encoding": "zstd, identity;q=0" },
	});
	expect(res.status).toBe(415);
	expect(res.headers.get("Accept-Encoding")).toBe("br, gzip");
	expect(await res.text()).toBe("Unsupported Media Type");
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": "zstd, *;q=0" } });
	expect(res.status).toBe(415);
	expect(res.headers.get("Accept-Encoding")).toBe("br, gzip");
	expect(await res.text()).toBe("Unsupported Media Type");

	// Check malformed `Accept-Encoding`
	res = await fetch(gzipUrl, { headers: { "Accept-Encoding": ",(,br,,,q=," } });
	expect(res.headers.get("Content-Encoding")).toBe("br");
	expect(await res.text()).toBe(testBody);

	// Check `Content-Type: text/html` is compressed (FL always compresses html)
	res = await fetch(defaultCompressedUrl);
	expect(res.headers.get("Content-Type")).toBe("text/html");
	expect(res.headers.get("Content-Encoding")).toBe("gzip");
	expect(await res.text()).toBe(testBody);

	// Check `Content-Type: text/event-stream` is not compressed (FL does not compress this mime type)
	res = await fetch(defaultUncompressedUrl);
	expect(res.headers.get("Content-Type")).toBe("text/event-stream");
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(await res.text()).toBe(testBody);
});

test("Miniflare: ignores nodejs_compat flags the compatibility date enables", async ({
	expect,
}) => {
	// workerd rejects a compatibility flag that its compatibility date already
	// enables, which `nodejs_compat` is as of `NODEJS_COMPAT_DEFAULT_ON_DATE`
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: NODEJS_COMPAT_DEFAULT_ON_DATE,
					compatibilityFlags: ["nodejs_compat", "nodejs_compat_v2"],
					manifest: singleModuleManifest(`
					import path from "node:path";

					export default {
						fetch() { return new Response(path.join("a", "b")); },
					};
					`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://placeholder");
	expect(await res.text()).toBe(path.posix.join("a", "b"));
});

test("Miniflare: custom service using Set-Cookie header", async ({
	expect,
}) => {
	const testCookies = [
		"key1=value1; Max-Age=3600",
		"key2=value2; Domain=example.com; Secure",
	];
	const { http } = await useServer((req, res) => {
		res.writeHead(200, { "Set-Cookie": testCookies });
		res.end();
	});
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					// Enable `Headers#getSetCookie()`:
					// https://github.com/cloudflare/workerd/blob/14b54764609c263ea36ab862bb8bf512f9b1387b/src/workerd/io/compatibility-date.capnp#L273-L278
					compatibilityDate: "2023-03-01",
					manifest: singleModuleManifest(`export default {
            async fetch(request, env, ctx) {
				const res = await env.CUSTOM.fetch(request);
				return Response.json(res.headers.getSetCookie());
            }
	    }`),
					env: {
						CUSTOM: {
							type: "fetcher",
							handler(request) {
								return fetch(http, request);
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://localhost");
	expect(await res.json()).toEqual(testCookies);
});

test("Miniflare: web socket kitchen sink", async ({
	expect,
	onTestFinished,
}) => {
	// Create deferred promises for asserting asynchronous event results
	const clientEventPromise = new DeferredPromise<MessageEvent>();
	const serverMessageEventPromise = new DeferredPromise<StandardMessageEvent>();
	const serverCloseEventPromise = new DeferredPromise<StandardCloseEvent>();

	// Create WebSocket origin server
	const server = http.createServer();
	const wss = new WebSocketServer({
		server,
		handleProtocols(protocols) {
			expect(protocols).toEqual(new Set(["protocol1", "protocol2"]));
			return "protocol2";
		},
	});
	wss.on("connection", (ws, req) => {
		// Testing receiving additional headers sent from upgrade request
		expect(req.headers["user-agent"]).toBe("Test");

		ws.send("hello from server");
		ws.addEventListener("message", serverMessageEventPromise.resolve);
		ws.addEventListener("close", serverCloseEventPromise.resolve);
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

	// Create Miniflare instance with WebSocket worker and custom service binding
	// fetching from WebSocket origin server
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						CUSTOM: {
							type: "fetcher",
							// Testing loopback server WebSocket coupling
							handler(request) {
								// Testing dispatchFetch custom cf injection
								expect(request.cf?.country).toBe("MF");
								// Testing dispatchFetch injects default cf values
								expect(request.cf?.regionCode).toBe("TX");
								expect(request.headers.get("MF-Custom-Service")).toBe(null);
								// Testing WebSocket-upgrading fetch
								return fetch(`http://127.0.0.1:${port}`, request);
							},
						},
					},
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
			event.respondWith(CUSTOM.fetch(event.request));
		})`,
				},
			},
		],
	});
	useDispose(mf);

	// Testing dispatchFetch WebSocket coupling
	const res = await mf.dispatchFetch("http://localhost", {
		headers: {
			Upgrade: "websocket",
			"User-Agent": "Test",
			"Sec-WebSocket-Protocol": "protocol1, protocol2",
		},
		cf: { country: "MF" },
	});

	assert(res.webSocket);
	res.webSocket.addEventListener("message", clientEventPromise.resolve);
	res.webSocket.accept();
	res.webSocket.send("hello from client");
	res.webSocket.close(1000, "Test Closure");
	// Test receiving additional headers from upgrade response
	expect(res.headers.get("Set-Cookie")).toBe("key=value");
	expect(res.headers.get("Sec-WebSocket-Protocol")).toBe("protocol2");

	// Check event results
	const clientEvent = await clientEventPromise;
	const serverMessageEvent = await serverMessageEventPromise;
	const serverCloseEvent = await serverCloseEventPromise;
	expect(clientEvent.data).toBe("hello from server");
	expect(serverMessageEvent.data).toBe("hello from client");
	expect(serverCloseEvent.code).toBe(1000);
	expect(serverCloseEvent.reason).toBe("Test Closure");
});

test("Miniflare: custom service binding to another Miniflare instance", async ({
	expect,
}) => {
	const mfOther = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				const { method, url } = request;
				const body = request.body && await request.text();
				return Response.json({ method, url, body });
			}
		}`),
				},
			},
		],
	});
	useDispose(mfOther);

	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						CUSTOM: {
							type: "fetcher",
							async handler(request) {
								// Check internal keys removed (e.g. `MF-Custom-Service`, `MF-Original-URL`)
								// https://github.com/cloudflare/miniflare/issues/475
								const keys = [...request.headers.keys()];
								expect(
									keys.filter((key) => key.toLowerCase().startsWith("mf-"))
								).toEqual([]);

								return await mfOther.dispatchFetch(request);
							},
						},
					},
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (event) => {
			event.respondWith(CUSTOM.fetch(event.request));
		})`,
				},
			},
		],
	});
	useDispose(mf);

	// Checking URL (including protocol/host) and body preserved through
	// `dispatchFetch()` and custom service bindings
	let res = await mf.dispatchFetch("https://custom1.mf/a?key=value");
	expect(await res.json()).toEqual({
		method: "GET",
		url: "https://custom1.mf/a?key=value",
		body: null,
	});

	res = await mf.dispatchFetch("https://custom2.mf/b", {
		method: "POST",
		body: "body",
	});
	expect(await res.json()).toEqual({
		method: "POST",
		url: "https://custom2.mf/b",
		body: "body",
	});

	// https://github.com/cloudflare/miniflare/issues/476
	res = await mf.dispatchFetch("https://custom3.mf/c", { method: "DELETE" });
	expect(await res.json()).toEqual({
		method: "DELETE",
		url: "https://custom3.mf/c",
		body: null,
	});
});
test("Miniflare: service binding to current worker", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: { SELF: { type: "worker", worker: kCurrentWorker } },
					manifest: singleModuleManifest(`export default {
			async fetch(request, env) {
				const { pathname } = new URL(request.url);
				if (pathname === "/callback") return new Response("callback");
				const response = await env.SELF.fetch("http://placeholder/callback");
				const text = await response.text();
				return new Response("body:" + text);
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("body:callback");
});
test("Miniflare: service binding to network", async ({ expect }) => {
	const { http } = await useServer((req, res) => res.end("network"));
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						NETWORK: { type: "network", allow: ["private"] },
					},
					manifest: singleModuleManifest(`export default {
			fetch(request, env) { return env.NETWORK.fetch(request); }
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch(http);
	expect(await res.text()).toBe("network");
});
test("Miniflare: service binding to external server", async ({ expect }) => {
	const { http } = await useServer((req, res) => res.end("external"));
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						EXTERNAL: { type: "external", address: http.host, http: {} },
					},
					manifest: singleModuleManifest(`export default {
			fetch(request, env) { return env.EXTERNAL.fetch(request); }
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://example.com");
	expect(await res.text()).toBe("external");
});
test("Miniflare: service binding to disk", async ({ expect }) => {
	const tmp = await useTmp();
	const testPath = path.join(tmp, "test.txt");
	await fs.writeFile(testPath, "👋");
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						DISK: { type: "disk", path: tmp, writable: true },
					},
					manifest: singleModuleManifest(`export default {
			fetch(request, env) { return env.DISK.fetch(request); }
		}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("https://example.com/test.txt");
	expect(await res.text()).toBe("👋");

	res = await mf.dispatchFetch("https://example.com/test.txt", {
		method: "PUT",
		body: "✏️",
	});
	expect(res.status).toBe(204);
	expect(await fs.readFile(testPath, "utf8")).toBe("✏️");
});
test("Miniflare: fails calls to Workers that aren't running", async ({
	expect,
}) => {
	const mf = new Miniflare({
		// Keeps Workers in other dev sessions out of reach
		enableDevRegistry: false,
		workers: [
			{
				config: {
					name: "app",
					compatibilityDate: "2025-05-01",
					env: {
						API: { type: "worker", worker: "missing" },
						COUNTER: {
							type: "durable-object",
							worker: "missing",
							exportName: "Counter",
						},
						FLOW: {
							type: "workflow",
							name: "flow",
							worker: "missing",
							exportName: "Flow",
						},
					},
					tailConsumers: [{ worker: "missing" }],
					manifest: singleModuleManifest(`
						export default {
							async fetch(request, env) {
								if (new URL(request.url).pathname === "/flow") {
									const flow = await env.FLOW.get("flow");
									return Response.json(await flow.status());
								}
								const api = await env.API.fetch("http://api/");
								let counter;
								try {
									const id = env.COUNTER.idFromName("a");
									const response = await env.COUNTER.get(id).fetch("http://counter/");
									counter = [response.status, await response.text()];
								} catch (error) {
									counter = error.message;
								}
								// Its run fails when the Engine calls the Workflow's Worker
								await env.FLOW.create({ id: "flow" });
								return Response.json({ api: [api.status, await api.text()], counter });
							}
						};
					`),
				},
			},
		],
	});
	useDispose(mf);

	const response = await mf.dispatchFetch("http://localhost/");
	const notFound =
		'Worker "missing" not found. Make sure it is running locally.';
	expect(await response.json()).toEqual({
		api: [503, notFound],
		counter: [503, notFound],
	});
	await vi.waitFor(async () => {
		const flow = await mf.dispatchFetch("http://localhost/flow");
		expect(await flow.json()).toMatchObject({
			status: "errored",
			error: { message: notFound },
		});
	});
});

test("Miniflare: service binding to named entrypoint", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					// `rpc` became the default as of 2024-04-03
					compatibilityDate: "2025-05-01",
					env: {
						A_RPC_SERVICE: {
							type: "worker",
							worker: kCurrentWorker,
							exportName: "RpcEntrypoint",
						},
						A_NAMED_SERVICE: {
							type: "worker",
							worker: "a",
							exportName: "namedEntrypoint",
						},
						B_NAMED_SERVICE: {
							type: "worker",
							worker: "b",
							exportName: "anotherNamedEntrypoint",
						},
					},
					manifest: singleModuleManifest(`
				import { WorkerEntrypoint } from "cloudflare:workers";
				export class RpcEntrypoint extends WorkerEntrypoint {
					ping() { return "a:rpc:pong"; }
				}

				export const namedEntrypoint = {
					fetch(request, env, ctx) { return new Response("a:named:pong"); }
				};

				export default {
					async fetch(request, env) {
						const aRpc = await env.A_RPC_SERVICE.ping();
						const aNamed = await (await env.A_NAMED_SERVICE.fetch("http://placeholder")).text();
						const bNamed = await (await env.B_NAMED_SERVICE.fetch("http://placeholder")).text();
						return Response.json({ aRpc, aNamed, bNamed });
					}
				}
				`),
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
				export const anotherNamedEntrypoint = {
					fetch(request, env, ctx) { return new Response("b:named:pong"); }
				};
				`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://placeholder");
	expect(await res.json()).toEqual({
		aRpc: "a:rpc:pong",
		aNamed: "a:named:pong",
		bNamed: "b:named:pong",
	});
});

test("Miniflare: service binding to named entrypoint that implements a method returning a plain object", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					// `rpc` became the default as of 2024-04-03
					compatibilityDate: "2025-05-01",
					env: {
						RPC_SERVICE: {
							type: "worker",
							worker: "b",
							exportName: "RpcEntrypoint",
						},
					},
					manifest: singleModuleManifest(`
				export default {
					async fetch(request, env) {
						const obj = await env.RPC_SERVICE.getObject();
						return Response.json({ obj });
					}
				}
				`),
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
					import { WorkerEntrypoint } from "cloudflare:workers";
					export class RpcEntrypoint extends WorkerEntrypoint {
						getObject() {
							return {
								isPlainObject: true,
								value: 123,
							}
						}
					}
				`),
				},
			},
		],
	});
	useDispose(mf);

	const bindings = await mf.getBindings<{ RPC_SERVICE: any }>();
	const o = await bindings.RPC_SERVICE.getObject();
	expect(o.isPlainObject).toEqual(true);
	expect(o.value).toEqual(123);
});

test("Miniflare: service binding to named entrypoint that implements a method returning an RpcTarget instance", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					// `rpc` became the default as of 2024-04-03
					compatibilityDate: "2025-05-01",
					env: {
						RPC_SERVICE: {
							type: "worker",
							worker: "b",
							exportName: "RpcEntrypoint",
						},
					},
					manifest: singleModuleManifest(`
				export default {
					async fetch(request, env) {
						const rpcTarget = await env.RPC_SERVICE.getRpcTarget();
						return Response.json(rpcTarget.id);
					}
				}
				`),
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
					import { WorkerEntrypoint, RpcTarget } from "cloudflare:workers";

					export class RpcEntrypoint extends WorkerEntrypoint {
						getRpcTarget() {
							return new SubService("test-id");
						}
					}

					class SubService extends RpcTarget {
						#id

						constructor(id) {
							super()
							this.#id = id
						}

						get id() {
							return this.#id
						}
					}
				`),
				},
			},
		],
	});
	useDispose(mf);

	const bindings = await mf.getBindings<{ RPC_SERVICE: any }>();
	const rpcTarget = await bindings.RPC_SERVICE.getRpcTarget();
	expect(rpcTarget.id).toEqual("test-id");
});

test("Miniflare: tail consumer called", async ({ expect }) => {
	const mf = new Miniflare({
		handleStructuredLogs: () => {},
		workers: [
			{
				config: {
					name: "a",
					tailConsumers: [{ worker: "b" }],
					compatibilityDate: "2025-04-28",
					env: {
						B: { type: "worker", worker: "b" },
					},
					manifest: singleModuleManifest(`

				export default {
					async fetch(request, env) {
						if(request.url.includes("b")) { return env.B.fetch(request)}
						console.log("Tail: log event")

						return new Response("hello from a");
					}
				}
				`),
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-04-28",
					manifest: singleModuleManifest(`
				let event;
				export default {
					fetch() {return Response.json(event)},
					tail(e) {event = e }
				};
				`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://placeholder");
	expect(await res.text()).toEqual("hello from a");
	expect(
		(
			(await (await mf.dispatchFetch("http://placeholder/b")).json()) as {
				logs: { message: string[] }[];
			}[]
		)[0].logs[0].message
	).toEqual(["Tail: log event"]);
});

test("Miniflare: experimental streaming tail consumer called", async ({
	expect,
}) => {
	const mf = new Miniflare({
		handleStructuredLogs: () => {},
		workers: [
			{
				config: {
					name: "a",
					experimental: { streamingTailConsumers: [{ worker: "b" }] },
					compatibilityDate: "2025-12-02",
					env: {
						B: { type: "worker", worker: "b" },
					},
					manifest: singleModuleManifest(`
				export default {
					async fetch(request, env) {
						if (request.url.includes("b")) { return env.B.fetch(request) }
						console.log("Tail: log event");
						return new Response("hello from a");
					}
				}
				`),
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-12-02",
					manifest: singleModuleManifest(`
				import { WorkerEntrypoint } from "cloudflare:workers";
				const events = [];
				export default class extends WorkerEntrypoint {
					fetch() { return Response.json(events) }
					tailStream(onset) {
						events.push(onset.event.type);
						return {
							log(event) { events.push(event.event.type) },
							outcome(event) { events.push(event.event.type) },
						};
					}
				}
				`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://placeholder");
	expect(await res.text()).toEqual("hello from a");
	// Each poll is routed through "a" too, which streams another onset/outcome
	// pair, so only check the events from the first invocation.
	await expect
		.poll(async () => {
			const events = (await (
				await mf.dispatchFetch("http://placeholder/b")
			).json()) as string[];
			return events.slice(0, 3);
		})
		.toEqual(["onset", "log", "outcome"]);
});

test("Miniflare: custom outbound service", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
					async fetch() {
						const res1 = await (await fetch("https://example.com/1")).text();
						const res2 = await (await fetch("https://example.com/2")).text();
						return Response.json({ res1, res2 });
					}
				}`),
				},
				dev: {
					outboundService: { type: "worker", worker: "b" },
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
					async fetch(request, env) {
						if (request.url === "https://example.com/1") {
							return new Response("one");
						} else {
							return fetch(request);
						}
					}
				}`),
				},
				dev: {
					outboundService: {
						type: "fetcher",
						handler(request) {
							return new Response(`fallback:${request.url}`);
						},
					},
				},
			},
		],
	});
	useDispose(mf);
	const res = await mf.dispatchFetch("http://localhost");
	expect(await res.json()).toEqual({
		res1: "one",
		res2: "fallback:https://example.com/2",
	});
});

test("Miniflare: custom outbound service passes through TCP sockets", async ({
	expect,
}) => {
	const tcpServer = net.createServer((socket) => {
		socket.on("data", () => {
			socket.write("pong");
		});
	});
	const listeningPromise = once(tcpServer, "listening");
	tcpServer.listen(0, "127.0.0.1");

	await listeningPromise;

	const address = tcpServer.address();
	assert(typeof address === "object" && address !== null);

	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-05-20",
					compatibilityFlags: ["nodejs_compat"],
					manifest: singleModuleManifest(`
			import { connect } from "cloudflare:sockets";

			export default {
				async fetch() {
				    const response = await fetch("https://example.com/path?query=1");
					const fetchBody = await response.text();
					const socket = connect({ hostname: "127.0.0.1", port: ${address.port} });
					const writer = socket.writable.getWriter();
					await writer.write(new TextEncoder().encode("ping"));
					const reader = socket.readable.getReader();
					const { value } = await reader.read();
					writer.releaseLock();
					reader.releaseLock();
					socket.close();

					return Response.json({
						fetchBody,
						socketBody: new TextDecoder().decode(value),
					});
				}
			};
		`),
				},
				dev: {
					outboundService: {
						type: "fetcher",
						handler(request) {
							return new Response(`intercepted:${request.url}`);
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	try {
		const response = await mf.dispatchFetch("http://localhost");
		const body = await response.json();
		expect({ status: response.status, body }).toEqual({
			status: 200,
			body: {
				fetchBody: "intercepted:https://example.com/path?query=1",
				socketBody: "pong",
			},
		});
	} finally {
		await new Promise<void>((resolve, reject) => {
			tcpServer.close((error) => (error ? reject(error) : resolve()));
		});
	}
});

test("Miniflare: can send GET request with body", async ({ expect }) => {
	// https://github.com/cloudflare/workerd/issues/1122
	const mf = new Miniflare({
		cf: { key: "value" },
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2023-08-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				return Response.json({
					cf: request.cf,
					contentLength: request.headers.get("Content-Length"),
					hasBody: request.body !== null,
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	// Can't use `dispatchFetch()` here as `fetch()` prohibits `GET` requests
	// with bodies/`Content-Length: 0` headers
	const url = await mf.ready;
	function get(opts: http.RequestOptions = {}): Promise<http.IncomingMessage> {
		return new Promise((resolve, reject) => {
			http.get(url, opts, resolve).on("error", reject);
		});
	}

	let res = await get();
	expect(await json(res)).toEqual({
		cf: { key: "value", clientAcceptEncoding: "" },
		contentLength: null,
		hasBody: false,
	});

	res = await get({ headers: { "content-length": "0" } });
	expect(await json(res)).toEqual({
		cf: { key: "value", clientAcceptEncoding: "" },
		contentLength: "0",
		hasBody: true,
	});
});

test("Miniflare: handles redirect responses", async ({ expect }) => {
	// https://github.com/cloudflare/workers-sdk/issues/5018

	const { http } = await useServer((req, res) => {
		// Check no special headers set
		const headerKeys = Object.keys(req.headers);
		expect(
			headerKeys.filter((key) => key.toLowerCase().startsWith("mf-"))
		).toEqual([]);

		const { pathname } = new URL(req.url ?? "", "http://placeholder");
		if (pathname === "/ping") {
			res.end("pong");
		} else if (pathname === "/redirect-back") {
			res.writeHead(302, { Location: "https://custom.mf/external-redirected" });
			res.end();
		} else {
			res.writeHead(404);
			res.end("Not Found");
		}
	});

	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2024-01-01",
					env: { EXTERNAL_URL: { type: "text", value: http.href } },
					manifest: singleModuleManifest(`export default {
			async fetch(request, env) {
				const url = new URL(request.url);
						const externalUrl = new URL(env.EXTERNAL_URL);
				if (url.pathname === "/redirect-relative") {
					return new Response(null, { status: 302, headers: { Location: "/relative-redirected" } });
				} else if (url.pathname === "/redirect-absolute") {
					url.pathname = "/absolute-redirected";
					return Response.redirect(url, 302);
				} else if (url.pathname === "/redirect-external") {
					externalUrl.pathname = "/ping";
					return Response.redirect(externalUrl, 302);
				} else if (url.pathname === "/redirect-external-and-back") {
							externalUrl.pathname = "/redirect-back";
					return Response.redirect(externalUrl, 302);
				} else {
					return new Response("end:" + url.href);
				}
			}
	}`),
				},
			},
		],
	});
	useDispose(mf);

	// Check relative redirect
	let res = await mf.dispatchFetch("https://custom.mf/redirect-relative", {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	expect(res.headers.get("Location")).toBe("/relative-redirected");
	await res.arrayBuffer(); // (drain)

	res = await mf.dispatchFetch("https://custom.mf/redirect-relative");
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("end:https://custom.mf/relative-redirected");

	// Check absolute redirect to same origin
	res = await mf.dispatchFetch("https://custom.mf/redirect-absolute", {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	expect(res.headers.get("Location")).toBe(
		"https://custom.mf/absolute-redirected"
	);
	await res.arrayBuffer(); // (drain)

	res = await mf.dispatchFetch("https://custom.mf/redirect-absolute");
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("end:https://custom.mf/absolute-redirected");

	// Check absolute redirect to external origin
	res = await mf.dispatchFetch("https://custom.mf/redirect-external", {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	expect(res.headers.get("Location")).toBe(new URL("/ping", http).href);
	await res.arrayBuffer(); // (drain)

	res = await mf.dispatchFetch("https://custom.mf/redirect-external");
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("pong");

	// Check absolute redirect to external origin, then redirect back to initial
	res = await mf.dispatchFetch("https://custom.mf/redirect-external-and-back", {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	expect(res.headers.get("Location")).toBe(
		new URL("/redirect-back", http).href
	);
	await res.arrayBuffer(); // (drain)

	res = await mf.dispatchFetch("https://custom.mf/redirect-external-and-back");
	expect(res.status).toBe(200);
	// External server redirects back to worker running in `workerd`
	expect(await res.text()).toBe("end:https://custom.mf/external-redirected");
});

test.for([undefined, "", "Bearer app-token"])(
	"Miniflare: preserves application Authorization %s for runtime authentication",
	async (authorization, { expect }) => {
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2024-01-01",
						manifest: singleModuleManifest(`export default {
					fetch(request) { return Response.json(request.headers.get("Authorization")); }
				}`),
					},
				},
			],
		});
		useDispose(mf);
		const unsafeRuntimeRequestAuthorization = vi.fn(
			(value: string | null) => `Runtime ${JSON.stringify(value)}`
		);
		const res = await mf.dispatchFetch(
			"https://custom.mf/",
			{
				headers:
					authorization === undefined ? {} : { Authorization: authorization },
			},
			{ unsafeRuntimeRequestAuthorization }
		);
		expect(await res.json()).toBe(
			`Runtime ${JSON.stringify(authorization ?? null)}`
		);
		expect(unsafeRuntimeRequestAuthorization).toHaveBeenCalledExactlyOnceWith(
			authorization ?? null
		);
	}
);

test.for(["HTTP", "WebSocket"])(
	"Miniflare: authenticates %s runtime dispatches across redirects",
	async (transport, { expect }) => {
		const externalRequests: http.IncomingHttpHeaders[] = [];
		const { http: externalUrl } = await useServer((req, res) => {
			externalRequests.push(req.headers);
			res.writeHead(302, { Location: "https://custom.mf/callback" });
			res.end();
		});
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2024-01-01",
						manifest: singleModuleManifest(`export default {
						fetch(request) {
							const url = new URL(request.url);
							if (url.pathname === "/start") {
								return Response.redirect(new URL("/same-origin", url));
							}
							if (url.pathname === "/same-origin") {
								return Response.redirect(${JSON.stringify(externalUrl.href)});
							}
							const payload = { authorization: request.headers.get("Authorization"), url: request.url };
							if (request.headers.get("Upgrade") === "websocket") {
								const pair = new WebSocketPair();
								pair[1].accept();
								pair[1].send(JSON.stringify(payload));
								pair[1].close(1000, "done");
								return new Response(null, { status: 101, webSocket: pair[0] });
							}
							return Response.json(payload);
						}
					}`),
					},
				},
			],
		});
		useDispose(mf);
		const unsafeRuntimeRequestAuthorization = vi.fn(
			(authorization: string | null) =>
				`Runtime secret ${JSON.stringify(authorization)}`
		);
		const res = await mf.dispatchFetch(
			"https://custom.mf/start",
			{
				headers: {
					Authorization: "Bearer app-token",
					Cookie: "app-cookie=present",
					...(transport === "WebSocket" ? { Upgrade: "websocket" } : {}),
				},
			},
			{ unsafeRuntimeRequestAuthorization }
		);
		const expected = {
			authorization: "Runtime secret null",
			url: "https://custom.mf/callback",
		};
		if (transport === "WebSocket") {
			expect(res.status).toBe(101);
			const webSocket = res.webSocket;
			assert(webSocket);
			const message = new DeferredPromise<MessageEvent>();
			webSocket.addEventListener("message", message.resolve);
			webSocket.accept();
			const { data } = await message;
			assert(typeof data === "string");
			expect(JSON.parse(data)).toEqual(expected);
		} else {
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(expected);
		}
		expect(unsafeRuntimeRequestAuthorization.mock.calls).toEqual([
			["Bearer app-token"],
			["Bearer app-token"],
			[null],
		]);
		expect(externalRequests).toHaveLength(1);
		expect(externalRequests[0].authorization).toBeUndefined();
		expect(externalRequests[0].cookie).toBeUndefined();
		expect(JSON.stringify(externalRequests)).not.toContain("secret");
		expect(
			Object.keys(externalRequests[0]).filter((key) => key.startsWith("mf-"))
		).toEqual([]);

		// Authentication belongs to this dispatch, not the Miniflare instance.
		const unauthenticated = await mf.dispatchFetch(
			"https://custom.mf/callback",
			{
				headers: { Authorization: "Bearer app-token" },
			}
		);
		expect(await unauthenticated.json()).toEqual({
			authorization: "Bearer app-token",
			url: "https://custom.mf/callback",
		});
		expect(unsafeRuntimeRequestAuthorization).toHaveBeenCalledTimes(3);
	}
);

test("Miniflare: custom upstream as origin (with colons)", async ({
	expect,
}) => {
	const upstream = await useServer((req, res) => {
		res.end(`upstream: ${new URL(req.url ?? "", "http://upstream")}`);
	});
	const mf = new Miniflare({
		upstream: new URL("/extra:extra/", upstream.http.toString()).toString(),
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch(request) {
				return fetch(request);
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	// Check rewrites protocol, hostname, and port, but keeps pathname and query
	const res = await mf.dispatchFetch("https://random:0/path:path?a=1");
	expect(await res.text()).toBe(
		"upstream: http://upstream/extra:extra/path:path?a=1"
	);
});
test("Miniflare: custom upstream as origin", async ({ expect }) => {
	const upstream = await useServer((req, res) => {
		res.end(`upstream: ${new URL(req.url ?? "", "http://upstream")}`);
	});
	const mf = new Miniflare({
		upstream: new URL("/extra/", upstream.http.toString()).toString(),
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				const resp = await (await fetch(request)).text();
						return Response.json({
							resp,
							host: request.headers.get("Host")
						});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	// Check rewrites protocol, hostname, and port, but keeps pathname and query
	const res = await mf.dispatchFetch("https://random:0/path?a=1");
	expect(await res.json()).toEqual({
		resp: "upstream: http://upstream/extra/path?a=1",
		host: upstream.http.host,
	});
});
test("Miniflare: custom upstream sets MF-Original-Hostname header", async ({
	expect,
}) => {
	const upstream = await useServer((req, res) => {
		res.end(`upstream`);
	});
	const mf = new Miniflare({
		upstream: upstream.http.toString(),
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				return Response.json({
					host: request.headers.get("Host"),
					originalHostname: request.headers.get("MF-Original-Hostname")
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	// Check that original hostname is preserved when using upstream
	const res = await mf.dispatchFetch(
		"https://my-original-host.example.com:8080/path?a=1"
	);
	expect(await res.json()).toEqual({
		host: upstream.http.host,
		originalHostname: "my-original-host.example.com:8080",
	});
});
test("Miniflare: MF-Original-Hostname header not set without upstream", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				return Response.json({
					originalHostname: request.headers.get("MF-Original-Hostname")
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	// Check that original hostname header is not set when not using upstream
	const res = await mf.dispatchFetch("https://random:0/path?a=1");
	expect(await res.json()).toEqual({
		originalHostname: null,
	});
});
test("Miniflare: set origin to original URL if proxy shared secret matches", async ({
	expect,
}) => {
	const mf = new Miniflare({
		unsafeProxySharedSecret: "SOME_PROXY_SHARED_SECRET_VALUE",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				return Response.json({
					host: request.headers.get("Host")
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://random:0/path?a=1", {
		headers: { "MF-Proxy-Shared-Secret": "SOME_PROXY_SHARED_SECRET_VALUE" },
	});
	expect(await res.json()).toEqual({
		host: "random:0",
	});
});
test("Miniflare: keep origin as listening host if proxy shared secret not provided", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
	  		async fetch(request) {
				return Response.json({
					host: request.headers.get("Host")
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://random:0/path?a=1");
	expect(await res.json()).toEqual({
		host: (await mf.ready).host,
	});
});
test("Miniflare: 400 error on proxy shared secret header when not configured", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
	  		async fetch(request) {
				return Response.json({
					host: request.headers.get("Host")
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://random:0/path?a=1", {
		headers: { "MF-Proxy-Shared-Secret": "SOME_PROXY_SHARED_SECRET_VALUE" },
	});
	expect(res.status).toBe(400);
	expect(await res.text()).toBe(
		"Disallowed header in request: MF-Proxy-Shared-Secret=SOME_PROXY_SHARED_SECRET_VALUE"
	);
});
test("Miniflare: 400 error on proxy shared secret header mismatch with configuration", async ({
	expect,
}) => {
	const mf = new Miniflare({
		unsafeProxySharedSecret: "SOME_PROXY_SHARED_SECRET_VALUE",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
	  		async fetch(request) {
				return Response.json({
					host: request.headers.get("Host")
				});
	  		}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://random:0/path?a=1", {
		headers: { "MF-Proxy-Shared-Secret": "BAD_PROXY_SHARED_SECRET" },
	});
	expect(res.status).toBe(400);
	expect(await res.text()).toBe(
		"Disallowed header in request: MF-Proxy-Shared-Secret=BAD_PROXY_SHARED_SECRET"
	);
});

test("Miniflare: `node:`, `cloudflare:` and `workerd:` modules", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["nodejs_compat", "rtti_api"],
					manifest: singleModuleManifest(`
			import assert from "node:assert";
			import { Buffer } from "node:buffer";
			import { connect } from "cloudflare:sockets";
			import rtti from "workerd:rtti";
			export default {
				fetch() {
					assert.strictEqual(typeof connect, "function");
					assert.strictEqual(typeof rtti, "object");
					return new Response(Buffer.from("test").toString("base64"))
				}
			}
		`),
				},
			},
		],
	});
	useDispose(mf);
	const res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("dGVzdA==");
});

test("Miniflare: modules in sub-directories", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: {
						mainModule: "index.js",
						modules: {
							"index.js": {
								type: "esm",
								contents: `import { b } from "./sub1/index.js"; export default { fetch() { return new Response(String(b + 3)); } }`,
							},
							"sub1/index.js": {
								type: "esm",
								contents: `import { c } from "./sub2/index.js"; export const b = c + 20;`,
							},
							"sub1/sub2/index.js": {
								type: "esm",
								contents: `export const c = 100;`,
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);
	const res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("123");
});

test("Miniflare: python modules", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["python_workers", "python_no_global_handlers"],
					manifest: {
						mainModule: "index.py",
						modules: {
							"index.py": {
								type: "python",
								contents: `from test_module import add
from workers import Response, WorkerEntrypoint

last_cron = ""

class Default(WorkerEntrypoint):
  def fetch(self, request):
    return Response(str(add(2,2)) + ":" + last_cron)

  async def scheduled(self, controller, env, ctx):
    global last_cron
    last_cron = controller.cron
    controller.noRetry()`,
							},
							"test_module.py": {
								type: "python",
								contents: `def add(a, b):\n  return a + b`,
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);
	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("4:");

	const worker = await mf.getWorker();
	expect(
		await worker.scheduled({
			cron: "python-cron",
			scheduledTime: new Date(0),
		})
	).toEqual({ outcome: "ok", noRetry: true });
	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("4:python-cron");
});

test("Miniflare: HTTPS fetches using browser CA certificates", async ({
	expect,
}) => {
	// example.com is intentionally maintained as a stable test endpoint by IANA.
	// We previously fetched https://workers.cloudflare.com/cf.json but that URL
	// now 301s to https://www.cloudflare.com/cf.json which 404s, so the test
	// was effectively asserting on an unintended 404 path rather than HTTPS CA
	// trust.
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return fetch("https://example.com/");
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	const res = await mf.dispatchFetch("http://localhost");
	expect(res.ok).toBe(true);
	await res.arrayBuffer(); // (drain)
});

test("Miniflare: accepts https requests", async ({ expect }) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		https: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return new Response("Hello world");
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://localhost");
	expect(res.ok).toBe(true);
	await res.arrayBuffer(); // (drain)

	expect(log.logs[0][1].startsWith("Ready on https://"));
});

// Regression test for https://github.com/cloudflare/workers-sdk/issues/9357
test("Miniflare: throws error messages that reflect the actual issue", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		https: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request, env, ctx) {
				Object.defineProperty("not an object", "node", "");

				return new Response('Hello World!');
			},
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://localhost");
	expect(await res.text()).toMatch(
		/TypeError: Object\.defineProperty called on non-object/
	);
});

test("Miniflare: manually triggered scheduled events", async ({ expect }) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeLocalExplorer: true,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let scheduledRun = false;
			export default {
				fetch() {
					return new Response(scheduledRun);
				},
				scheduled(controller) {
					scheduledRun = true;
					if (controller.cron === "failure") throw new Error("failure");
					controller.noRetry();
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch("http://localhost/cdn-cgi/local/scheduled");
	expect(await res.text()).toBe("ok");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/scheduled?format=json"
	);
	expect(await res.json()).toEqual({ outcome: "ok", noRetry: true });

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("true");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/scheduled?format=json&cron=failure"
	);
	expect(res.status).toBe(500);
	expect(await res.json()).toEqual({ outcome: "exception", noRetry: false });
});

test("Miniflare: manually triggered scheduled events with assets", async ({
	expect,
}) => {
	const log = new TestLog();
	const tmp = await useTmp();
	await fs.writeFile(
		path.join(tmp, "foo.html"),
		"<!doctype html><p>asset</p>",
		"utf8"
	);
	await fs.writeFile(path.join(tmp, "foo.md"), "asset", "utf8");
	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					// Unmatched requests (e.g. `/`) fall back to the user worker below,
					// so the asset router must know a user worker is present.
					assets: { directory: tmp, hasUserWorker: true },
					manifest: singleModuleManifest(`
				let scheduledRun = false;
				let cron;
				let scheduledTime;
				export default {
					fetch() {
						return Response.json({ scheduledRun, cron, scheduledTime });
					},
					scheduled(controller, env, ctx) {
						scheduledRun = true;
						cron = controller.cron;
						scheduledTime = Number(controller.scheduledTime);
						controller.noRetry();
					}
				}`),
				},
			},
		],
	});
	useDispose(mf);

	type ScheduledResult = {
		scheduledRun: boolean;
		cron?: string;
		scheduledTime?: number;
	};

	let res = await mf.dispatchFetch("http://localhost");
	let json = (await res.json()) as ScheduledResult;
	expect(json.scheduledRun).toBe(false);
	expect(json.cron).toBe(undefined);
	expect(json.scheduledTime).toBe(undefined);

	res = await mf.dispatchFetch("http://localhost/foo");
	expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
	expect(await res.text()).toBe("<!doctype html><p>asset</p>");

	res = await mf.dispatchFetch("http://localhost/foo.md");
	expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
	expect(await res.text()).toBe("asset");

	res = await mf.dispatchFetch("http://localhost/cdn-cgi/local/scheduled");
	expect(await res.text()).toBe("ok");

	res = await mf.dispatchFetch("http://localhost");
	json = (await res.json()) as ScheduledResult;
	expect(json.scheduledRun).toBe(true);
	expect(json.cron).toBe("");
	expect(json.scheduledTime).toBeDefined();

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/scheduled?format=json&cron=0+0+0+0+0&time=1234567890987"
	);
	expect(await res.json()).toEqual({
		outcome: "ok",
		noRetry: true,
	});

	res = await mf.dispatchFetch("http://localhost");
	json = (await res.json()) as ScheduledResult;
	expect(json.scheduledRun).toBe(true);
	expect(json.cron).toBe("0 0 0 0 0");
	expect(json.scheduledTime).toBe(1234567890987);
});

test("Miniflare: manually triggered email handler - valid email", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let receivedEmail = false;
			export default {
				fetch() {
					return new Response(receivedEmail);
				},
				email(emailMessage) {
					receivedEmail = true;
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
Message-ID: <im-a-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe("Worker successfully processed email");
	expect(res.status).toBe(200);

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("true");
});

test("Miniflare: manually triggered email handler - setReject does not throw", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let receivedEmail = false;
			export default {
				fetch() {
					return new Response(receivedEmail);
				},
				async email(emailMessage) {
					await emailMessage.setReject("I just don't like this email :(")
					receivedEmail = true;
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
Message-ID: <im-a-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe(
		"Worker rejected email with the following reason: I just don't like this email :("
	);
	expect(res.status).toBe(400);

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("true");
});

test("Miniflare: manually triggered email handler - forward does not throw", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let receivedEmail = false;
			export default {
				fetch() {
					return new Response(receivedEmail);
				},
				async email(emailMessage) {
					await emailMessage.forward("mark.s@example.com")
					receivedEmail = true;
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
Message-ID: <im-a-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe("Worker successfully processed email");
	expect(res.status).toBe(200);

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("true");
});

test("Miniflare: manually triggered email handler - exposes canBeForwarded on ForwardableEmailMessage", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let messageDetails = null;
			export default {
				fetch() {
					return Response.json(messageDetails);
				},
				async email(emailMessage) {
					messageDetails = {
						canBeForwarded: emailMessage.canBeForwarded,
						hasCanBeForwarded: "canBeForwarded" in emailMessage,
						rawSize: emailMessage.rawSize,
					};
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.json()).toBe(null);

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
Message-ID: <im-a-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe("Worker successfully processed email");
	expect(res.status).toBe(200);

	res = await mf.dispatchFetch("http://localhost");
	const details = (await res.json()) as {
		canBeForwarded: boolean;
		hasCanBeForwarded: boolean;
		rawSize: number;
	};
	expect(details.canBeForwarded).toBe(true);
	expect(details.hasCanBeForwarded).toBe(true);
	expect(details.rawSize).toBeGreaterThan(0);
});

test("Miniflare: manually triggered email handler - invalid email, no message id", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			let receivedEmail = false;
			export default {
				fetch() {
					return new Response(receivedEmail);
				},
				email(emailMessage) {
					receivedEmail = true;
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe(
		"Email could not be parsed: invalid or no message id provided"
	);
	expect(res.status).toBe(400);

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");
});

test("Miniflare: manually triggered email handler - missing email() handler", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export default {
				fetch() {
					return new Response("ok");
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	const raw = `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
Message-ID: <im-a-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
`;
	const res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: raw,
			method: "POST",
		}
	);
	const body = await res.text();
	expect(res.status).toBe(500);
	expect(body).toBe(
		"Worker does not export an email() handler; message stored without delivery."
	);

	const jsonRes = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?format=json&from=someone@example.com&to=someone-else@example.com",
		{ body: raw, method: "POST" }
	);
	expect(jsonRes.status).toBe(500);
	expect(await jsonRes.json()).toEqual({
		outcome: "exception",
		forwards: [],
		replies: [],
		events: [
			{
				type: "unhandled",
				timestamp: expect.any(String),
			},
		],
	});
});

test("Miniflare: manually triggered email handler - reply handler works", async ({
	expect,
}) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import {EmailMessage} from "cloudflare:email"
			let receivedEmail = false;
			export default {
				fetch() {
					return new Response(receivedEmail);
				},
				async email(emailMessage) {
					await emailMessage.reply(new EmailMessage(
						"someone-else@example.com",
						"someone@example.com",
						(new Response(
\`From: someone else <someone-else@example.com>
To: someone <someone@example.com>
In-Reply-To: <im-a-random-message-id@example.com>
Message-ID: <im-another-random-message-id@example.com>
MIME-Version: 1.0
Content-Type: text/plain

This is a random email body.
\`)).body
					));

					receivedEmail = true;
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("false");

	res = await mf.dispatchFetch(
		"http://localhost/cdn-cgi/local/email?from=someone@example.com&to=someone-else@example.com",
		{
			body: `From: someone <someone@example.com>
To: someone else <someone-else@example.com>
MIME-Version: 1.0
Message-ID: <im-a-random-message-id@example.com>
Content-Type: text/plain

This is a random email body.
`,
			method: "POST",
		}
	);
	expect(await res.text()).toBe("Worker successfully processed email");
	expect(res.status).toBe(200);

	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("true");
});

test("Miniflare: manually triggered email handler - structured result", async ({
	expect,
}) => {
	const log = new TestLog();
	const mf = new Miniflare({
		log,
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import { EmailMessage } from "cloudflare:email";

			export default {
				async email(message) {
					const mode = message.to.split("@")[0];
					if (mode === "rejected") {
						message.setReject("blocked sender");
						return;
					}

					await message.forward(
						"archive@example.com",
						new Headers({ "X-Test": mode })
					);
					const replyPrefix =
						\`From: reply-\${mode}@example.com\\r\\n\` +
						\`To: \${message.from}\\r\\n\` +
						\`In-Reply-To: <\${mode}@example.com>\\r\\n\` +
						\`References: <\${mode}@example.com>\\r\\n\` +
						\`Message-ID: <reply-\${mode}@example.com>\\r\\n\` +
						"Content-Type: text/plain\\r\\n\\r\\n";
					const replyBody = mode === "large"
						? "x".repeat(
								${MAX_EMAIL_BODY_BYTES} -
								new TextEncoder().encode(replyPrefix).byteLength -
								1
							) + "€complete reply"
						: \`Reply for \${mode}\\r\\n\`;
					await message.reply(new EmailMessage(
						\`reply-\${mode}@example.com\`,
						message.from,
						replyPrefix + replyBody
					));

					if (mode === "exception") {
						message.setReject("triggered exception");
						throw new Error("email handler failed");
					}
				}
			}`),
				},
			},
		],
	});
	useDispose(mf);

	async function dispatchEmail(mode: string) {
		const response = await mf.dispatchFetch(
			`http://localhost/cdn-cgi/local/email?format=json&from=sender@example.com&to=${mode}@example.com`,
			{
				method: "POST",
				body: `From: sender <sender@example.com>\r\nTo: ${mode} <${mode}@example.com>\r\nMessage-ID: <${mode}@example.com>\r\nContent-Type: text/plain\r\n\r\nMessage for ${mode}\r\n`,
			}
		);
		const result = await response.json();

		expect(response.status).toBe(mode === "exception" ? 500 : 200);

		return result as {
			outcome: string;
			rejectReason?: string;
			forwards: {
				recipient: string;
				headers: [string, string][];
				messageId: string;
			}[];
			replies: { messageId: string; sender: string; raw: string }[];
			events: (
				| {
						type: "forward" | "reply";
						timestamp: string;
						messageId: string;
				  }
				| {
						type: "received" | "reject" | "unhandled";
						timestamp: string;
				  }
			)[];
		};
	}

	const okResult = await dispatchEmail("ok");
	expect(okResult).toMatchObject({
		outcome: "ok",
		forwards: [
			{
				recipient: "archive@example.com",
				headers: [["x-test", "ok"]],
				messageId: expect.any(String),
			},
		],
		replies: [
			{
				sender: "reply-ok@example.com",
				messageId: expect.any(String),
				raw: expect.stringContaining("Reply for ok"),
			},
		],
	});
	expect(okResult.events).toEqual([
		{
			type: "received",
			timestamp: expect.any(String),
		},
		{
			type: "forward",
			timestamp: expect.any(String),
			messageId: okResult.forwards[0]?.messageId,
		},
		{
			type: "reply",
			timestamp: expect.any(String),
			messageId: okResult.replies[0]?.messageId,
		},
	]);

	const largeResult = await dispatchEmail("large");
	const largeReply = largeResult.replies[0]?.raw ?? "";
	expect(new TextEncoder().encode(largeReply).byteLength).toBeGreaterThan(
		MAX_EMAIL_BODY_BYTES
	);
	expect(largeReply).toContain("€complete reply");
	expect(largeReply).not.toContain("\uFFFD");

	const rejectedResult = await dispatchEmail("rejected");
	expect(rejectedResult).toMatchObject({
		outcome: "ok",
		rejectReason: "blocked sender",
		forwards: [],
		replies: [],
	});
	expect(rejectedResult.events).toEqual([
		{ type: "received", timestamp: expect.any(String) },
		{ type: "reject", timestamp: expect.any(String) },
	]);

	const exceptionResult = await dispatchEmail("exception");
	expect(exceptionResult).toMatchObject({
		outcome: "exception",
		rejectReason: "triggered exception",
		forwards: [
			{
				recipient: "archive@example.com",
				headers: [["x-test", "exception"]],
			},
		],
		replies: [
			{
				messageId: expect.any(String),
				sender: "reply-exception@example.com",
				raw: expect.stringContaining("Reply for exception"),
			},
		],
	});
	expect(exceptionResult.events).toEqual([
		{ type: "received", timestamp: expect.any(String) },
		{
			type: "forward",
			timestamp: expect.any(String),
			messageId: exceptionResult.forwards[0]?.messageId,
		},
		{
			type: "reply",
			timestamp: expect.any(String),
			messageId: exceptionResult.replies[0]?.messageId,
		},
		{ type: "reject", timestamp: expect.any(String) },
	]);
	expect(log.logsAtLevel(LogLevel.ERROR)).toContainEqual(
		expect.stringContaining("Error: email handler failed")
	);
});

test("Miniflare: unrecognised /cdn-cgi/local/ routes fall through to user worker", async ({
	expect,
}) => {
	const mf = new Miniflare({
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export default {
				fetch() {
					return new Response("Hello world");
				}
			}
		`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://localhost/cdn-cgi/local/foo");
	expect(await res.text()).toBe("Hello world");
	expect(res.status).toBe(200);
});

test("Miniflare: other /cdn-cgi/ routes", async ({ expect }) => {
	const mf = new Miniflare({
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export default {
				fetch() {
					return new Response("Hello world");
				}
			}
		`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://localhost/cdn-cgi/foo");
	expect(await res.text()).toBe("Hello world");
	expect(res.status).toBe(200);
});

test("Miniflare: blocks non-local Host headers from reaching /cdn-cgi/ routes", async ({
	expect,
}) => {
	const mf = new Miniflare({
		unsafeTriggerHandlers: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export default {
				fetch() {
					return new Response("Hello world");
				}
			}
		`),
				},
			},
		],
	});
	useDispose(mf);

	const url = await mf.ready;
	const directUrlStatus = await new Promise<number>((resolve, reject) => {
		const req = http.get(
			`${url.origin}/cdn-cgi/foo`,
			{ setHost: false, headers: { Host: "example.trycloudflare.com" } },
			(res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			}
		);
		req.on("error", reject);
	});

	expect(directUrlStatus).toBe(403);

	const originalUrlStatus = await new Promise<number>((resolve, reject) => {
		const req = http.get(
			`${url.origin}/foo`,
			{
				setHost: false,
				headers: {
					Host: "example.trycloudflare.com",
					"MF-Original-URL": "http://localhost/cdn-cgi/local/scheduled",
				},
			},
			(res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			}
		);
		req.on("error", reject);
	});

	expect(originalUrlStatus).toBe(403);
});

test("Miniflare: listens on ipv6", async ({ expect }) => {
	const log = new TestLog();

	const mf = new Miniflare({
		log,
		host: "*",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return new Response("Hello world");
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const url = await mf.ready;

	let response = await fetch(`http://localhost:${url.port}`);
	expect(response.ok).toBe(true);

	response = await fetch(`http://[::1]:${url.port}`);
	expect(response.ok).toBe(true);

	response = await fetch(`http://127.0.0.1:${url.port}`);
	expect(response.ok).toBe(true);
});

test("Miniflare: dispose() immediately after construction", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
				},
			},
		],
	});
	const readyPromise = mf.ready;
	// Attach rejection handler BEFORE dispose() to prevent unhandled rejection
	const readyAssertion = expect(readyPromise).rejects.toThrow(
		new MiniflareCoreError("ERR_DISPOSED", "Cannot use disposed instance")
	);
	await mf.dispose();
	await readyAssertion;
});

test("Miniflare: getBindings() returns all bindings", async ({
	expect,
	onTestFinished,
}) => {
	const tmp = await useTmp();
	const blobPath = path.join(tmp, "blob.txt");
	await fs.writeFile(blobPath, "blob");
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export class DurableObject {}
			export default { fetch() { return new Response(null, { status: 404 }); } }
		`),
					env: {
						STRING: { type: "text", value: "hello" },
						OBJECT: { type: "json", value: { a: 1, b: { c: 2 } } },
						SELF: { type: "worker", worker: "" },
						DB: { type: "d1", id: "DB" },
						DO: {
							type: "durable-object",
							worker: "",
							exportName: "DurableObject",
						},
						KV: { type: "kv", id: "KV" },
						QUEUE: { type: "queue", name: "QUEUE" },
						BUCKET: { type: "r2", name: "BUCKET" },
					},
					exports: {
						DurableObject: { type: "durable-object", storage: "legacy-kv" },
					},
				},
				legacy: {
					textBlobBindings: { TEXT: blobPath },
					dataBlobBindings: { DATA: blobPath },
				},
			},
		],
	});
	let disposed = false;
	onTestFinished(() => {
		if (!disposed) {
			return mf.dispose();
		}
	});

	interface Env {
		STRING: string;
		OBJECT: unknown;
		TEXT: string;
		DATA: ArrayBuffer;
		SELF: ReplaceWorkersTypes<Fetcher>;
		DB: D1Database;
		DO: ReplaceWorkersTypes<DurableObjectNamespace>;
		KV: ReplaceWorkersTypes<KVNamespace>;
		QUEUE: Queue<unknown>;
		BUCKET: ReplaceWorkersTypes<R2Bucket>;
	}
	const bindings = await mf.getBindings<Env>();

	expect(bindings).toMatchObject({
		STRING: "hello",
		OBJECT: { a: 1, b: { c: 2 } },
		TEXT: "blob",
	});
	expect(bindings.DATA).toEqual(viewToBuffer(utf8Encode("blob")));

	const opts: util.InspectOptions = { colors: false };
	expect(util.inspect(bindings.SELF, opts)).toMatch(/name: 'Fetcher'/);
	expect(util.inspect(bindings.DB, opts)).toMatch(/name: 'D1Database'/);
	expect(util.inspect(bindings.DO, opts)).toMatch(
		/name: 'DurableObjectNamespace'/
	);
	expect(util.inspect(bindings.KV, opts)).toMatch(/name: 'KvNamespace'/);
	expect(util.inspect(bindings.QUEUE, opts)).toMatch(/name: 'WorkerQueue'/);
	expect(util.inspect(bindings.BUCKET, opts)).toMatch(/name: 'R2Bucket'/);

	// Check with WebAssembly binding (aren't supported by modules workers)
	const addWasmPath = path.join(tmp, "add.wasm");
	await fs.writeFile(addWasmPath, ADD_WASM_MODULE);
	await mf.setOptions({
		workers: [
			{
				config: { name: "", compatibilityDate: "2025-05-01" },
				legacy: {
					serviceWorkerScript:
						'addEventListener("fetch", (event) => event.respondWith(new Response(null, { status: 404 })));',
					wasmBindings: { ADD: addWasmPath },
				},
			},
		],
	});
	const { ADD } = await mf.getBindings<{ ADD: WebAssembly.Module }>();
	const instance = new WebAssembly.Instance(ADD);
	assert(typeof instance.exports.add === "function");
	expect((instance.exports.add as (a: number, b: number) => number)(1, 2)).toBe(
		3
	);

	// Check bindings poisoned after dispose
	await mf.dispose();
	disposed = true;
	expect(() => bindings.KV.get("key")).toThrow(
		new Error(
			"Attempted to use poisoned stub. Stubs to runtime objects must be re-created after calling `Miniflare#setOptions()` or `Miniflare#dispose()`."
		)
	);
});
test("Miniflare: getWorker() allows dispatching events directly", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					// Pre-`queues_json_messages` (2024-03-18) so structured-clone
					// message bodies (Uint8Array/Date) round-trip unchanged
					compatibilityDate: "2000-01-01",
					manifest: singleModuleManifest(`
		let lastScheduledController;
		let lastQueueBatch;
		export default {
			async fetch(request, env, ctx) {
				const { pathname } = new URL(request.url);
				if (pathname === "/scheduled") {
					return Response.json({
						scheduledTime: lastScheduledController?.scheduledTime,
						cron: lastScheduledController?.cron,
					});
				} else if (pathname === "/queue") {
					return Response.json({
						queue: lastQueueBatch.queue,
						messages: lastQueueBatch.messages.map((message) => ({
						id: message.id,
						timestamp: message.timestamp.getTime(),
						body: message.body,
						bodyType: message.body.constructor.name,
						})),
					});
				} else if (pathname === "/get-url") {
					return new Response(request.url);
				} else {
					return new Response(null, { status: 404 });
				}
			},
			async scheduled(controller, env, ctx) {
				lastScheduledController = controller;
				if (controller.cron === "* * * * *") controller.noRetry();
			},
			async queue(batch, env, ctx) {
				lastQueueBatch = batch;
				if (batch.queue === "needy") batch.retryAll();
				for (const message of batch.messages) {
					if (message.id === "perfect") message.ack();
				}
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);
	const fetcher = await mf.getWorker();

	// Check `Fetcher#scheduled()` (implicitly testing `Fetcher#fetch()`)
	let scheduledResult = await fetcher.scheduled({
		cron: "* * * * *",
	});
	expect(scheduledResult).toEqual({ outcome: "ok", noRetry: true });
	scheduledResult = await fetcher.scheduled({
		scheduledTime: new Date(1000),
		cron: "30 * * * *",
	});
	expect(scheduledResult).toEqual({ outcome: "ok", noRetry: false });

	let res = await fetcher.fetch("http://localhost/scheduled");
	const scheduledController = await res.json();
	expect(scheduledController).toEqual({
		scheduledTime: 1000,
		cron: "30 * * * *",
	});

	// Check `Fetcher#queue()`
	let queueResult = await fetcher.queue("needy", [
		{ id: "a", timestamp: new Date(1000), body: "a", attempts: 1 },
		{ id: "b", timestamp: new Date(2000), body: { b: 1 }, attempts: 1 },
	]);
	expect(queueResult).toEqual({
		outcome: "ok",
		ackAll: false,
		retryBatch: {
			retry: true,
		},
		explicitAcks: [],
		retryMessages: [],
	});
	queueResult = await fetcher.queue("queue", [
		{
			id: "c",
			timestamp: new Date(3000),
			body: new Uint8Array([1, 2, 3]),
			attempts: 1,
		},
		{
			id: "perfect",
			timestamp: new Date(4000),
			body: new Date(5000),
			attempts: 1,
		},
	]);
	expect(queueResult).toEqual({
		outcome: "ok",
		ackAll: false,
		retryBatch: {
			retry: false,
		},
		explicitAcks: ["perfect"],
		retryMessages: [],
	});

	res = await fetcher.fetch("http://localhost/queue");
	const queueBatch = await res.json();
	expect(queueBatch).toEqual({
		queue: "queue",
		messages: [
			{
				id: "c",
				timestamp: 3000,
				body: { 0: 1, 1: 2, 2: 3 },
				bodyType: "Uint8Array",
			},
			{
				id: "perfect",
				timestamp: 4000,
				body: "1970-01-01T00:00:05.000Z",
				bodyType: "Date",
			},
		],
	});

	// Check `Fetcher#fetch()`
	res = await fetcher.fetch("https://dummy:1234/get-url");
	expect(await res.text()).toBe("https://dummy:1234/get-url");
});
test("Miniflare: getBindings() and friends return bindings for different workers", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
					export class DurableObject {}
					export default { fetch() { return new Response("a"); } }
				`),
					env: {
						DB: { type: "d1", id: "DB" },
						DO: {
							type: "durable-object",
							worker: "a",
							exportName: "DurableObject",
						},
					},
					exports: {
						DurableObject: { type: "durable-object", storage: "legacy-kv" },
					},
				},
			},
			{
				// 2nd worker unnamed, to validate that not specifying a name when
				// getting bindings gives the entrypoint, not the unnamed worker
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						KV: { type: "kv", id: "KV" },
						QUEUE: { type: "queue", name: "QUEUE" },
					},
				},
				legacy: {
					serviceWorkerScript:
						'addEventListener("fetch", (event) => event.respondWith(new Response("unnamed")));',
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					env: {
						BUCKET: { type: "r2", name: "BUCKET" },
					},
				},
				legacy: {
					serviceWorkerScript:
						'addEventListener("fetch", (event) => event.respondWith(new Response("b")));',
				},
			},
		],
	});
	useDispose(mf);

	// Check `getBindings()`
	let bindings = await mf.getBindings();
	expect(Object.keys(bindings)).toEqual(["DB", "DO"]);
	bindings = await mf.getBindings("");
	expect(Object.keys(bindings)).toEqual(["KV", "QUEUE"]);
	bindings = await mf.getBindings("b");
	expect(Object.keys(bindings)).toEqual(["BUCKET"]);
	await expect(() => mf.getBindings("c")).rejects.toThrow(
		new TypeError('"c" worker not found')
	);

	// Check `getWorker()`
	let fetcher = await mf.getWorker();
	expect(await (await fetcher.fetch("http://localhost")).text()).toBe("a");
	fetcher = await mf.getWorker("");
	expect(await (await fetcher.fetch("http://localhost")).text()).toBe(
		"unnamed"
	);
	fetcher = await mf.getWorker("b");
	expect(await (await fetcher.fetch("http://localhost")).text()).toBe("b");
	await expect(() => mf.getWorker("c")).rejects.toThrow(
		new TypeError('"c" worker not found')
	);

	// Check `getD1Database()`
	let binding: unknown = await mf.getD1Database("DB");
	expect(binding).toBeDefined();
	await expect(() => mf.getD1Database("DO")).rejects.toThrow(
		new TypeError(`No D1 database binding named "DO" found in "a" worker.`)
	);
	await expect(() => mf.getD1Database("DB", "c")).rejects.toThrow(
		new TypeError(`No D1 database binding named "DB" found in "c" worker.`)
	);

	// Check `getDurableObjectNamespace()`
	binding = await mf.getDurableObjectNamespace("DO");
	expect(binding).toBeDefined();
	await expect(() => mf.getDurableObjectNamespace("DO", "c")).rejects.toThrow(
		new TypeError(
			`No Durable Object namespace binding named "DO" found in "c" worker.`
		)
	);

	// Check `getKVNamespace()`
	binding = await mf.getKVNamespace("KV", "");
	expect(binding).toBeDefined();
	await expect(() => mf.getKVNamespace("KV", "c")).rejects.toThrow(
		new TypeError(`No KV namespace binding named "KV" found in "c" worker.`)
	);

	// Check `getQueueProducer()`
	binding = await mf.getQueueProducer("QUEUE", "");
	expect(binding).toBeDefined();
	await expect(() => mf.getQueueProducer("QUEUE", "c")).rejects.toThrow(
		new TypeError(
			`No Queue producer binding named "QUEUE" found in "c" worker.`
		)
	);

	// Check `getR2Bucket()`
	binding = await mf.getR2Bucket("BUCKET", "b");
	expect(binding).toBeDefined();
	await expect(() => mf.getR2Bucket("BUCKET", "c")).rejects.toThrow(
		new TypeError(`No R2 bucket binding named "BUCKET" found in "c" worker.`)
	);
});

test("Miniflare: unsafeEvictDurableObject() resets in-memory state and preserves durable storage", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "do-worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export class Counter {
				constructor(state) {
					this.state = state;
					this.memoryCount = 0;
				}

				async fetch() {
					this.memoryCount += 1;
					const storageCount = ((await this.state.storage.get("count")) ?? 0) + 1;
					await this.state.storage.put("count", storageCount);
					return Response.json({
						memoryCount: this.memoryCount,
						storageCount,
					});
				}
			}

			export default {
				fetch(_request, env) {
					const id = env.COUNTER.idFromName("user-123");
					return env.COUNTER.get(id).fetch("http://counter");
				}
			};
		`),
					env: {
						COUNTER: {
							type: "durable-object",
							worker: "do-worker",
							exportName: "Counter",
						},
					},
					exports: {
						Counter: { type: "durable-object", storage: "legacy-kv" },
					},
				},
			},
		],
	});
	useDispose(mf);

	let response = await mf.dispatchFetch("http://localhost");
	expect(await response.json()).toEqual({
		memoryCount: 1,
		storageCount: 1,
	});

	await mf.unsafeEvictDurableObject("do-worker", "Counter", {
		name: "user-123",
	});

	response = await mf.dispatchFetch("http://localhost");
	expect(await response.json()).toEqual({
		memoryCount: 1,
		storageCount: 2,
	});
});

test("Miniflare: unsafeEvictDurableObject() does not block the Node.js event loop while the Durable Object awaits Node.js", async ({
	expect,
}) => {
	// Eviction waits for the Durable Object's `waitUntil()` work. If that work
	// awaits a Node.js service binding, a synchronous (`Atomics.wait()`) proxy
	// call would block Node.js from ever answering it, until workerd gave up
	// after 30 seconds.
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "do-worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export class Busy {
				constructor(ctx, env) {
					this.ctx = ctx;
					this.env = env;
				}

				fetch() {
					this.ctx.waitUntil(this.env.NODE.fetch("http://node/"));
					return new Response("started");
				}
			}

			export default {
				fetch(_request, env) {
					return env.BUSY.get(env.BUSY.idFromName("busy")).fetch("http://busy");
				}
			};
		`),
					env: {
						BUSY: {
							type: "durable-object",
							worker: "do-worker",
							exportName: "Busy",
						},
						NODE: {
							type: "node-handler",
							handler: (_req, res) => {
								setTimeout(() => res.end("done"), 300);
							},
						},
					},
					exports: {
						Busy: { type: "durable-object", storage: "sqlite" },
					},
				},
			},
		],
	});
	useDispose(mf);

	const response = await mf.dispatchFetch("http://localhost");
	expect(await response.text()).toBe("started");

	let ticks = 0;
	const interval = setInterval(() => ticks++, 10);
	const start = Date.now();
	try {
		await mf.unsafeEvictDurableObject("do-worker", "Busy", { name: "busy" });
	} finally {
		clearInterval(interval);
	}
	expect(Date.now() - start).toBeLessThan(5000);
	expect(ticks).toBeGreaterThan(5);
});

test("Miniflare: unsafeEvictDurableObject() rejects for a Durable Object that is not running", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "do-worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			export class Counter {
				fetch() {
					return new Response("ok");
				}
			}
			export default { fetch: () => new Response("ok") };
		`),
					exports: {
						Counter: { type: "durable-object", storage: "legacy-kv" },
					},
				},
			},
		],
	});
	useDispose(mf);

	await expect(
		mf.unsafeEvictDurableObject("do-worker", "Counter", { name: "cold" })
	).rejects.toThrow(/not currently running/);
});

test("Miniflare: unsafeResetStorage() deletes all local storage without restarting", async ({
	expect,
}) => {
	const mf = new Miniflare({
		unsafeLocalExplorer: true,
		workers: [
			{
				config: {
					name: "worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";

			export class Counter extends DurableObject {
				inMemory = 0;
				increment() {
					this.inMemory++;
					const stored = (this.ctx.storage.kv.get("count") ?? 0) + 1;
					this.ctx.storage.kv.put("count", stored);
					return { inMemory: this.inMemory, stored };
				}
			}

			export class SleepWorkflow extends WorkflowEntrypoint {
				async run(event, step) {
					await step.sleep("sleep", "1 hour");
				}
			}

			export default {
				async fetch(request, env) {
					const counter = env.COUNTER.get(env.COUNTER.idFromName("counter"));
					switch (new URL(request.url).pathname) {
						case "/write":
							await env.KV.put("key", "value");
							await env.BUCKET.put("key", "value");
							await env.DB.exec("CREATE TABLE entries (key TEXT)");
							await env.WORKFLOW.create({ id: "instance" });
							await env.QUEUE.send("queued");
							await env.QUEUE.send("delayed", { delaySeconds: 1 });
							await env.SEND_EMAIL.send({
								from: "sender@example.com",
								to: "recipient@example.com",
								subject: "Hello",
								text: "Hello",
							});
							return Response.json(await counter.increment());
						case "/read":
							return Response.json({
								kv: await env.KV.get("key"),
								r2: (await env.BUCKET.get("key"))?.key ?? null,
								d1: (
									await env.DB.prepare(
										"SELECT name FROM sqlite_master WHERE name = 'entries'"
									).all()
								).results.length,
								workflow: await env.WORKFLOW.get("instance")
									.then((instance) => instance.status())
									.then(({ status }) => status, (error) => error.message),
								counter: await counter.increment(),
							});
						case "/create-workflow":
							return new Response((await env.WORKFLOW.create({ id: "instance" })).id);
						case "/send-delayed":
							await env.QUEUE.send("after", { delaySeconds: 1 });
							return new Response(null, { status: 204 });
					}
					return new Response(null, { status: 404 });
				},
				async queue(batch, env) {
					for (const message of batch.messages) {
						await env.KV.put("delivered:" + message.body, "1");
					}
				},
			};
		`),
					env: {
						KV: { type: "kv", id: "kv" },
						BUCKET: { type: "r2", name: "bucket" },
						DB: { type: "d1", id: "db" },
						COUNTER: {
							type: "durable-object",
							worker: "worker",
							exportName: "Counter",
						},
						WORKFLOW: {
							type: "workflow",
							name: "sleep",
							worker: "worker",
							exportName: "SleepWorkflow",
						},
						QUEUE: { type: "queue", name: "queue" },
						SEND_EMAIL: { type: "send-email" },
					},
					triggers: [{ type: "queue", name: "queue", maxBatchTimeout: 1 }],
					exports: {
						Counter: { type: "durable-object", storage: "sqlite" },
						SleepWorkflow: { type: "workflow", name: "sleep" },
					},
				},
			},
		],
	});
	useDispose(mf);
	async function listSentEmails() {
		const response = await mf.dispatchFetch(
			"http://localhost/cdn-cgi/local/explorer/api/local/email/sending"
		);
		return ((await response.json()) as { result: unknown[] }).result;
	}

	let response = await mf.dispatchFetch("http://localhost/write");
	expect(await response.json()).toEqual({ inMemory: 1, stored: 1 });
	await expect(mf.listDurableObjectIds("Counter")).resolves.toHaveLength(1);
	await expect(listSentEmails()).resolves.toHaveLength(1);

	await mf.unsafeResetStorage();

	await expect(mf.listDurableObjectIds("Counter")).resolves.toEqual([]);
	await expect(listSentEmails()).resolves.toEqual([]);
	response = await mf.dispatchFetch("http://localhost/read");
	expect(await response.json()).toEqual({
		kv: null,
		r2: null,
		d1: 0,
		workflow: "instance.not_found",
		counter: { inMemory: 1, stored: 1 },
	});
	response = await mf.dispatchFetch("http://localhost/create-workflow");
	expect(await response.text()).toBe("instance");

	// Messages sent before the reset would be delivered with or before this one
	await mf.dispatchFetch("http://localhost/send-delayed");
	const kv = await mf.getKVNamespace("KV");
	await vi.waitFor(
		async () => expect(await kv.get("delivered:after")).toBe("1"),
		{ timeout: 10_000 }
	);
	expect(await kv.get("delivered:queued")).toBeNull();
	expect(await kv.get("delivered:delayed")).toBeNull();
});

test("Miniflare: allows direct access to workers", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (e) => e.respondWith(new Response("a")))`,
				},
				dev: {
					unsafeDirectSockets: [{ port: 0 }],
				},
			},
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/*" }],
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (e) => e.respondWith(new Response("b")))`,
				},
			},
			{
				config: {
					name: "c",
					compatibilityDate: "2025-05-01",
				},
				legacy: {
					serviceWorkerScript: `addEventListener("fetch", (e) => e.respondWith(new Response("c")))`,
				},
				dev: {
					unsafeDirectSockets: [{ host: "127.0.0.1" }],
				},
			},
			{
				config: {
					name: "d",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
					import { WorkerEntrypoint } from "cloudflare:workers";
					export class One extends WorkerEntrypoint {
						fetch() { return new Response("d:1"); }
					}
					export const two = {
						fetch() { return new Response("d:2"); }
					};
					export const three = {
						fetch() { return new Response("d:2"); }
					};
				`),
				},
				dev: {
					unsafeDirectSockets: [{ entrypoint: "One" }, { entrypoint: "two" }],
				},
			},
		],
	});
	useDispose(mf);

	// Check can access workers as usual
	let res = await mf.dispatchFetch("http://localhost/");
	expect(await res.text()).toBe("b");

	// Check can access workers directly
	// (`undefined` worker name should default to entrypoint, not unnamed worker)
	const aURL = await mf.unsafeGetDirectURL();
	const cURL = await mf.unsafeGetDirectURL("c");
	res = await fetch(aURL);
	expect(await res.text()).toBe("a");
	res = await fetch(cURL);
	expect(await res.text()).toBe("c");

	// Check can access workers directly with different entrypoints
	const d1URL = await mf.unsafeGetDirectURL("d", "One");
	const d2URL = await mf.unsafeGetDirectURL("d", "two");
	res = await fetch(d1URL);
	expect(await res.text()).toBe("d:1");
	res = await fetch(d2URL);
	expect(await res.text()).toBe("d:2");

	// Can can only access configured for direct access
	await expect(mf.unsafeGetDirectURL("z")).rejects.toThrow(
		new TypeError('"z" worker not found')
	);
	await expect(mf.unsafeGetDirectURL("")).rejects.toThrow(
		new TypeError('Direct access disabled in "" worker for default entrypoint')
	);
	await expect(mf.unsafeGetDirectURL("d", "three")).rejects.toThrow(
		new TypeError('Direct access disabled in "d" worker for "three" entrypoint')
	);
});

test("Miniflare: connectHandlers deliver raw TCP connections to the Worker's connect() handler", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
						export default {
							async connect(socket) {
								const reader = socket.readable.getReader();
								const writer = socket.writable.getWriter();
								const { value } = await reader.read();
								await writer.write(value);
								await writer.close();
							},
						};
					`),
					triggers: [{ type: "connect", protocol: "tcp", port: 0 }],
				},
			},
		],
	});
	onTestFinished(() => mf.dispose());

	const socket = await mf.dispatchConnect();
	socket.write("hello");
	expect(await text(socket)).toBe("hello");
});

test("Miniflare: connectHandlers deliver UDP datagrams to the Worker's connect() handler", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
						export default {
							async connect(socket) {
								const reader = socket.readable.getReader();
								const writer = socket.writable.getWriter();
								const { value } = await reader.read();
								await writer.write(value);
							},
						};
					`),
					triggers: [
						{
							type: "connect",
							protocol: "udp",
							address: "::1",
							port: 0,
							idleTimeoutMs: 1_000,
							maxPendingBytes: 65_536,
						},
					],
				},
			},
		],
	});
	onTestFinished(() => mf.dispose());
	await mf.ready;
	await expect(mf.dispatchConnect()).rejects.toThrow(
		"No TCP connect triggers configured for entrypoint worker"
	);

	const client = await mf.dispatchConnect({ protocol: "udp" });
	client.send("hello");
	const [message] = await once(client, "message");
	expect(message.toString()).toBe("hello");
});

test("Miniflare: dispatchConnect selects Worker TCP triggers", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
						export default {
							async connect(socket) {
								const writer = socket.writable.getWriter();
								await writer.write(new TextEncoder().encode("a"));
								await writer.close();
							},
						};
					`),
					// Let workerd bind the port atomically. Trigger-selection
					// ambiguity is covered without sockets in connect.spec.ts.
					triggers: [{ type: "connect", protocol: "tcp", port: 0 }],
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
						export default {
							async connect(socket) {
								const writer = socket.writable.getWriter();
								await writer.write(new TextEncoder().encode("b"));
								await writer.close();
							},
						};
					`),
					triggers: [{ type: "connect", protocol: "tcp", port: 0 }],
				},
			},
		],
	});
	onTestFinished(() => mf.dispose());

	await expect(mf.dispatchConnect({ port: 123 })).rejects.toThrow(
		"TCP connect trigger on port 123 not found for entrypoint worker"
	);

	const entrypointSocket = await mf.dispatchConnect();
	expect(await text(entrypointSocket)).toBe("a");
	const explicitPortSocket = await mf.dispatchConnect({ port: 0 });
	expect(await text(explicitPortSocket)).toBe("a");
	const secondWorkerSocket = await mf.dispatchConnect({ workerName: "b" });
	expect(await text(secondWorkerSocket)).toBe("b");
});

test("Miniflare: dispatchConnect sockets are closed on dispose", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
						export default {
							async connect(socket) {
								await socket.readable.pipeTo(socket.writable);
							},
						};
					`),
					triggers: [
						{ type: "connect", protocol: "tcp", port: 0 },
						{ type: "connect", protocol: "udp", port: 0 },
					],
				},
			},
		],
	});
	let disposed = false;
	onTestFinished(async () => {
		if (!disposed) {
			await mf.dispose();
		}
	});

	const socket = await mf.dispatchConnect();
	const closed = once(socket, "close");
	const datagramSocket = await mf.dispatchConnect({ protocol: "udp" });
	const datagramClosed = once(datagramSocket, "close");
	await mf.dispose();
	disposed = true;
	await Promise.all([closed, datagramClosed]);
	expect(socket.destroyed).toBe(true);
});

test("Miniflare: allows RPC between multiple instances", async ({ expect }) => {
	const mf1 = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
			import { WorkerEntrypoint } from "cloudflare:workers";
			export class TestEntrypoint extends WorkerEntrypoint {
				ping() { return "pong"; }
			}
		`),
				},
				dev: {
					unsafeDirectSockets: [{ entrypoint: "TestEntrypoint" }],
				},
			},
		],
	});
	useDispose(mf1);

	const testEntrypointUrl = await mf1.unsafeGetDirectURL("", "TestEntrypoint");

	const mf2 = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["experimental"],
					manifest: singleModuleManifest(`
			export default {
				async fetch(request, env, ctx) {
					const result = await env.SERVICE.ping();
					return new Response(result);
				}
			}
		`),
					env: {
						SERVICE: {
							type: "external",
							address: testEntrypointUrl.host,
							http: {},
						},
					},
				},
			},
		],
	});
	useDispose(mf2);

	const res = await mf2.dispatchFetch("http://placeholder");
	expect(await res.text()).toBe("pong");
});

// Only test `MINIFLARE_WORKERD_PATH` on Unix. The test uses a Node.js script
// with a shebang, directly as the replacement `workerd` binary, which won't
// work on Windows.
const isWindows = process.platform === "win32";
const unixSerialTest = test.skipIf(isWindows);
unixSerialTest(
	"Miniflare: MINIFLARE_WORKERD_PATH overrides workerd path",
	{ concurrent: false },
	async ({ expect, onTestFinished }) => {
		const workerdPath = path.join(FIXTURES_PATH, "little-workerd.mjs");

		const original = process.env.MINIFLARE_WORKERD_PATH;
		process.env.MINIFLARE_WORKERD_PATH = workerdPath;
		onTestFinished(() => {
			// Setting key/values pairs on `process.env` coerces values to strings
			if (original === undefined) {
				delete process.env.MINIFLARE_WORKERD_PATH;
			} else {
				process.env.MINIFLARE_WORKERD_PATH = original;
			}
		});

		const mf = new Miniflare({
			// This fake runtime only implements the entry socket, not debugger RPC.
			enableDevRegistry: false,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: "" },
				},
			],
		});
		useDispose(mf);

		const res = await mf.dispatchFetch("http://localhost");
		expect(await res.text()).toBe(
			"When I grow up, I want to be a big workerd!"
		);
	}
);

// When workerd exits before sending all listen events on FD3, Miniflare should
// detect this and throw ERR_RUNTIME_FAILURE instead of hanging indefinitely.
// See https://github.com/cloudflare/workers-sdk/issues/14077
unixSerialTest(
	"Miniflare: throws ERR_RUNTIME_FAILURE when workerd exits before all sockets are ready",
	{ concurrent: false },
	async ({ expect, onTestFinished }) => {
		const workerdPath = path.join(FIXTURES_PATH, "crashing-workerd.mjs");

		const original = process.env.MINIFLARE_WORKERD_PATH;
		process.env.MINIFLARE_WORKERD_PATH = workerdPath;
		onTestFinished(() => {
			if (original === undefined) {
				delete process.env.MINIFLARE_WORKERD_PATH;
			} else {
				process.env.MINIFLARE_WORKERD_PATH = original;
			}
		});

		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
					},
					legacy: { serviceWorkerScript: "" },
				},
			],
		});
		onTestFinished(() => mf.dispose().catch(() => {}));

		await expect(mf.ready).rejects.toThrow(MiniflareCoreError);
		await expect(mf.ready).rejects.toThrow(/Workers runtime failed to start/);
	}
);

const TIMEZONE_WORKER = `
	export default {
		fetch() {
			return Response.json({
				tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
			});
		}
	}
`;

test(
	"Miniflare: workerd subprocess defaults to TZ=UTC to match production",
	{ concurrent: false },
	async ({ expect }) => {
		// Deliberately set the host TZ to a non-UTC value, otherwise the test
		// would falsely pass: the test-runner's vitest globalSetup already sets
		// `process.env.TZ = "UTC"`, which would propagate to workerd via the
		// inherited `process.env`.
		vi.stubEnv("TZ", "America/Chicago");
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(TIMEZONE_WORKER),
					},
				},
			],
		});
		useDispose(mf);

		const res = await mf.dispatchFetch("http://localhost");
		expect(await res.json()).toEqual({ tz: "UTC" });
	}
);

// Skipped on Windows because workerd-on-Windows always reports `UTC` from
// `Intl.DateTimeFormat().resolvedOptions().timeZone` regardless of the `TZ`
// env var. A diagnostic probe on Windows CI showed that every value tried
// (`America/Chicago`, `Asia/Tokyo`, `Europe/London`, `Etc/GMT+5`, `Etc/UTC`,
// `UTC`, `PST8PDT`) all resolved to `UTC`. This is a workerd limitation on
// Windows; the override mechanism itself (passing the env var through) is
// platform-independent and exercised on macOS/Linux.
unixSerialTest(
	"Miniflare: unsafeRuntimeEnv overrides the default workerd subprocess env",
	{ concurrent: false },
	async ({ expect }) => {
		vi.stubEnv("TZ", "UTC");

		const mf = new Miniflare({
			unsafeRuntimeEnv: { TZ: "America/Chicago" },
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(TIMEZONE_WORKER),
					},
				},
			],
		});
		useDispose(mf);

		const res = await mf.dispatchFetch("http://localhost");
		expect(await res.json()).toEqual({ tz: "America/Chicago" });
	}
);

test("Miniflare: workerd crash during startup => ERR_RUNTIME_FAILURE", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import { abortIsolate } from "cloudflare:workers";
			abortIsolate("crash!");
			export default {
				fetch(request) {
					return new Response("ok");
				},
			}
		`),
				},
			},
		],
	});
	// dispose() on a startup-failed instance propagates the same
	// ERR_RUNTIME_FAILURE
	onTestFinished(() => mf.dispose().catch(() => {}));

	await expect(mf.ready).rejects.toMatchObject({
		code: "ERR_RUNTIME_FAILURE",
		message: expect.stringContaining("The Workers runtime failed to start."),
	});
});

test.for(["GET", "POST", "PUT"])(
	"Miniflare: dispatchFetch does not replay a processed %s after a response failure",
	async (method, { expect }) => {
		const pendingResponse = new DeferredPromise<http.ServerResponse>();
		const gate = await useServer((req, res) => pendingResponse.resolve(res));
		const mf = new Miniflare({
			log: new TestLog(),
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2026-09-26",
						manifest: singleModuleManifest(`
			let counter = 0;
			export default {
				fetch(request) {
					if (new URL(request.url).pathname === "/count") {
						return new Response(String(counter));
					}
					counter++;
					if (counter > 1) return new Response("unexpected replay");
					const { readable, writable } = new FixedLengthStream(10);
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode("hello"));
						},
						async pull(controller) {
							await fetch(${JSON.stringify(gate.http.href)});
							controller.error(new Error("response failed after side effect"));
						}
					}).pipeTo(writable).catch(() => {});
					return new Response(readable, { headers: { etag: '"replay-test"' } });
				}
			};
		`),
					},
				},
			],
		});
		useDispose(mf);

		const worker = await mf.getWorker();
		const response = await mf.dispatchFetch("http://placeholder/mutate", {
			method,
			headers: { "accept-encoding": "identity" },
		});
		assert(response.body);
		const reader = response.body.getReader();
		expect(await reader.read()).toEqual({
			done: false,
			value: utf8Encode("hello"),
		});
		const failedResponse = expect(reader.read()).rejects.toThrow();
		// Fail the stream only after the client receives the first chunk
		(await pendingResponse).end("ok");
		await failedResponse;
		const count = await worker.fetch("http://placeholder/count");
		expect(await count.text()).toBe("1");
	}
);

test("Miniflare: dispatchFetch closes idle runtime sockets before workerd", async ({
	expect,
	onTestFinished,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-26",
					manifest: singleModuleManifest(
						'export default { fetch() { return new Response("ok"); } };'
					),
				},
			},
		],
	});
	useDispose(mf);
	const runtimeOrigin = (await mf.ready).origin;
	let runtimeSocket: net.Socket | undefined;
	const onSendHeaders = (message: unknown) => {
		const { request, socket } = message as {
			request: { origin: string };
			socket: net.Socket;
		};
		if (request.origin === runtimeOrigin) {
			runtimeSocket = socket;
		}
	};
	diagnosticsChannel.subscribe("undici:client:sendHeaders", onSendHeaders);
	onTestFinished(() => {
		diagnosticsChannel.unsubscribe("undici:client:sendHeaders", onSendHeaders);
	});

	const response = await mf.dispatchFetch("http://localhost/idle-close");
	expect(await response.text()).toBe("ok");
	assert(runtimeSocket);
	const socket = runtimeSocket;
	await expect
		.poll(() => socket.destroyed, { interval: 50, timeout: 2_500 })
		.toBe(true);

	const nextResponse = await mf.dispatchFetch("http://localhost/idle-close");
	expect(await nextResponse.text()).toBe("ok");
});

test.for(["GET", "POST", "PUT"])(
	"Miniflare: workerd crash in %s handler => restart",
	async (method, { expect }) => {
		const runtimeRestarted = new DeferredPromise<void>();
		const mf = new Miniflare({
			unsafeHandleRuntimeRestart: () => runtimeRestarted.resolve(),
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2026-09-26",
						manifest: singleModuleManifest(`
			import { abortIsolate } from "cloudflare:workers";
			let counter = 1;
			export default {
				fetch(request) {
					if (new URL(request.url).searchParams.get("crash")) {
						abortIsolate("test crash");
					}
					return new Response(\`ok \${counter++}\`);
				},
			}
		`),
					},
				},
			],
		});
		useDispose(mf);

		const ready = await mf.ready;
		const worker = await mf.getWorker();
		const init = { method, body: method === "GET" ? undefined : "hello" };
		const r1 = await mf.dispatchFetch("http://placeholder/", init);
		expect(await r1.text()).toBe("ok 1");

		const r2 = await mf.dispatchFetch("http://placeholder/", init);
		expect(await r2.text()).toBe("ok 2");

		// Trigger crash
		await expect(
			mf.dispatchFetch("http://placeholder/?crash=1", init)
		).rejects.toThrow();

		await runtimeRestarted;
		expect(await mf.ready).toEqual(ready);
		expect(() => worker.fetch("http://placeholder/")).toThrow(/poisoned stub/);

		// Exercise the existing dispatch pool first, before other clients connect
		// The counter starts over in the restarted runtime
		for (let counter = 1; counter <= 3; counter++) {
			const response = await mf.dispatchFetch("http://placeholder/", init);
			expect(response.status).toBe(200);
			expect(await response.text()).toBe(`ok ${counter}`);
		}

		const r3 = await mf.dispatchFetch("http://placeholder/", init);
		expect(await r3.text()).toBe("ok 4");
		const restartedWorker = await mf.getWorker();
		const r4 = await restartedWorker.fetch("http://placeholder/");
		expect(await r4.text()).toBe("ok 5");
	}
);

test("Miniflare: warns when workerd is restarted after a crash", async ({
	expect,
}) => {
	const log = new TestLog();
	const runtimeRestarted = new DeferredPromise<void>();
	const mf = new Miniflare({
		log,
		unsafeHandleRuntimeRestart: () => runtimeRestarted.resolve(),
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import { abortIsolate } from "cloudflare:workers";
			export default {
				fetch(request) {
					if (new URL(request.url).searchParams.get("crash")) {
						abortIsolate("test crash");
					}
					return new Response("ok");
				},
			}
		`),
				},
			},
		],
	});
	useDispose(mf);

	await mf.ready;
	await expect(
		mf.dispatchFetch("http://placeholder/?crash=1")
	).rejects.toThrow();
	await runtimeRestarted;

	// Recovering silently makes a crash look like an unexplained restart, so the
	// user must always be told, even though Miniflare goes on to recover.
	expect(log.logsAtLevel(LogLevel.WARN)).toContain(
		"The Workers runtime crashed unexpectedly and is being restarted (crash #1). " +
			"Any additional runtime output above may indicate the cause."
	);
});

test("Miniflare: logs post-restart callback failures", async ({ expect }) => {
	const log = new TestLog();
	const logError = vi.spyOn(log, "error").mockImplementation(() => {});
	const callbackCalled = new DeferredPromise<void>();
	const mf = new Miniflare({
		log,
		async unsafeHandleRuntimeRestart() {
			callbackCalled.resolve();
			throw new Error("callback failed");
		},
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
			import { abortIsolate } from "cloudflare:workers";
			export default {
				fetch(request) {
					if (new URL(request.url).searchParams.get("crash")) {
						abortIsolate("test crash");
					}
					return new Response("ok");
				},
			}
		`),
				},
			},
		],
	});
	useDispose(mf);

	await mf.ready;
	await expect(
		mf.dispatchFetch("http://placeholder/?crash=1")
	).rejects.toThrow();
	await callbackCalled;

	await vi.waitFor(() => {
		expect(logError).toHaveBeenCalledWith(
			expect.objectContaining({
				message:
					"The Workers runtime restarted, but the runtime restart callback failed.",
			})
		);
	});
	const response = await mf.dispatchFetch("http://placeholder/");
	expect(await response.text()).toBe("ok");
});

test.for(["Miniflare first", "Undici first"])(
	"Miniflare: SDK requests default to HTTP/1.1 (%s)",
	async (importOrder, { onTestFinished }) => {
		const server = createSecureServer({
			cert: CERT,
			key: KEY,
			allowHTTP1: true,
		});
		server.on("request", (request, response) => {
			response.end(request.httpVersion);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		onTestFinished(() => util.promisify(server.close).call(server));
		const address = server.address();
		assert(address && typeof address !== "string");
		const destination = `https://127.0.0.1:${address.port}/`;
		const caPath = path.join(await useTmp(), "ca.pem");
		await fs.writeFile(caPath, CERT);
		const options = {
			cf: false,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`export default {
						fetch() { return Response.redirect(${JSON.stringify(destination)}); }
					}`),
					},
				},
			],
		};
		const execFile = util.promisify(childProcess.execFile);
		await execFile(
			process.execPath,
			[path.join(FIXTURES_PATH, "http-version.cjs")],
			{
				env: {
					...process.env,
					IMPORT_ORDER: importOrder,
					DESTINATION: destination,
					MINIFLARE_OPTIONS: JSON.stringify(options),
					NODE_EXTRA_CA_CERTS: caPath,
					NODE_USE_ENV_PROXY: "0",
				},
				timeout: 15_000,
			}
		);
	}
);

test.skipIf(!process.allowedNodeEnvironmentFlags.has("--use-env-proxy")).for([
	{ mode: "env", undiciFirst: false, custom: "none" },
	{ mode: "env", undiciFirst: true, custom: "none" },
	{ mode: "flag", undiciFirst: false, custom: "none" },
	{ mode: "off", undiciFirst: false, custom: "none" },
	{ mode: "env", undiciFirst: true, custom: "before" },
	{ mode: "env", undiciFirst: false, custom: "after" },
	{ mode: "env", undiciFirst: false, custom: "none", replaceHttpAgent: true },
	{
		mode: "env",
		undiciFirst: false,
		custom: "none",
		replaceHttpAgent: true,
		clearProxyEnv: true,
	},
])(
	"Miniflare: external redirect proxy (mode=$mode, Undici first=$undiciFirst, custom dispatcher=$custom, replace HTTP agent=$replaceHttpAgent, clear proxy env=$clearProxyEnv)",
	async (
		{ mode, undiciFirst, custom, replaceHttpAgent, clearProxyEnv },
		{ onTestFinished }
	) => {
		const { http: destination } = await useServer((req, res) => {
			res.end("direct");
		});
		const proxy = http.createServer((request, response) => {
			if (request.url !== destination.href) {
				response.statusCode = 502;
			}
			response.end("proxied");
		});
		proxy.on("connect", (request, socket) => {
			if (request.url !== destination.host) {
				socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
				return;
			}
			socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			socket.once("data", () => {
				socket.end(
					"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied"
				);
			});
		});
		proxy.listen(0, "127.0.0.1");
		await once(proxy, "listening");
		onTestFinished(() => util.promisify(proxy.close).call(proxy));
		const address = proxy.address();
		assert(address && typeof address !== "string");
		const proxyURL = `http://127.0.0.1:${address.port}`;
		const cfPath =
			mode === "env" && !undiciFirst && custom === "none" && !clearProxyEnv
				? path.join(await useTmp(), "cf.json")
				: false;
		const options = {
			cf: cfPath,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`export default {
							fetch() { return Response.redirect(${JSON.stringify(destination.href)}); }
						}`),
					},
				},
			],
		};
		const execFile = util.promisify(childProcess.execFile);
		await execFile(
			process.execPath,
			[
				...(mode === "flag" ? ["--use-env-proxy"] : []),
				path.join(FIXTURES_PATH, "external-redirect-proxy.cjs"),
			],
			{
				env: {
					...process.env,
					NODE_OPTIONS: "",
					DESTINATION: destination.href,
					PROXY_URL: proxyURL,
					MINIFLARE_OPTIONS: JSON.stringify(options),
					PROXY_TEST_CASE: JSON.stringify({
						mode,
						custom,
						undiciFirst,
						replaceHttpAgent,
						clearProxyEnv,
					}),
					NODE_USE_ENV_PROXY: mode === "env" ? "1" : "0",
					HTTP_PROXY: proxyURL,
					http_proxy: proxyURL,
					HTTPS_PROXY: proxyURL,
					https_proxy: proxyURL,
					NO_PROXY: "",
					no_proxy: "",
				},
				timeout: 15_000,
			}
		);
	}
);

test("Miniflare: exits cleanly", async ({ expect }) => {
	const miniflarePath = require.resolve("miniflare");
	const result = childProcess.spawn(
		process.execPath,
		[
			"--no-warnings", // Hide experimental warnings
			"-e",
			`
			const { Miniflare, Log, LogLevel } = require(${JSON.stringify(miniflarePath)});
			const mf = new Miniflare({
				verbose: true,
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-05-01",
							manifest: {
								mainModule: "index.mjs",
								modules: {
									"index.mjs": {
										type: "esm",
										contents: \`export default {
					fetch() {
						return new Response("body");
					}
				}\`,
									},
								},
							},
						},
					},
				],
			});
			(async () => {
				const res = await mf.dispatchFetch("http://placeholder/");
				const text = await res.text();
				process.send(text);
				process.disconnect();
			})();
	  `,
		],
		{
			stdio: [/* in */ "ignore", /* out */ "pipe", /* error */ "pipe", "ipc"],
		}
	);

	// Make sure workerd started
	const [message] = await once(result, "message");
	expect(message).toBe("body");

	// Check exit doesn't output anything
	const closePromise = once(result, "close");
	result.kill("SIGINT");
	assert(result.stdout !== null && result.stderr !== null);
	const stdout = await text(result.stdout);
	const stderr = await text(result.stderr);
	await closePromise;
	expect(stdout).toBe("");
	expect(stderr).toBe("");
});

test("Miniflare: supports unsafe eval bindings", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch(req, env, ctx) {
				const three = env.UNSAFE_EVAL.eval("2 + 1");
				const fn = env.UNSAFE_EVAL.newFunction(
					"return \`the computed value is \${n}\`", "", "n"
				);
				return new Response(fn(three));
			}
		}`),
				},
				dev: {
					unsafeEvalBinding: "UNSAFE_EVAL",
				},
			},
		],
	});
	useDispose(mf);

	const response = await mf.dispatchFetch("http://localhost");
	expect(response.ok).toBe(true);
	expect(await response.text()).toBe("the computed value is 3");
});

test("Miniflare: getCf() returns a standard cf object", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
				},
			},
		],
	});
	useDispose(mf);

	const cf = await mf.getCf();
	expect(cf).toMatchObject({
		colo: "DFW",
		city: "Austin",
		regionCode: "TX",
	});
});

test("Miniflare: getCf() returns a user provided cf object", async ({
	expect,
}) => {
	const mf = new Miniflare({
		cf: {
			myFakeField: "test",
		},
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(""),
				},
			},
		],
	});
	useDispose(mf);

	const cf = await mf.getCf();
	expect(cf).toEqual({ myFakeField: "test" });
});

test("Miniflare: dispatchFetch() can override cf", async ({ expect }) => {
	const mf = new Miniflare({
		cf: {
			myFakeField: "test",
		},
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return Response.json(request.cf) } }"
					),
				},
			},
		],
	});
	useDispose(mf);

	const cf = await mf.dispatchFetch("http://example.com/", {
		cf: { myFakeField: "test2" },
	});
	const cfJson = (await cf.json()) as { myFakeField: string };
	expect(cfJson.myFakeField).toEqual("test2");
});

test("Miniflare: CF-Connecting-IP is injected", async ({ expect }) => {
	const mf = new Miniflare({
		cf: {
			myFakeField: "test",
		},
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get('CF-Connecting-IP')) } }"
					),
				},
			},
		],
	});
	useDispose(mf);

	const ip = await mf.dispatchFetch("http://example.com/");
	expect(await ip.text()).toEqual("127.0.0.1");
});

test("Miniflare: CF-Connecting-IP is injected (ipv6)", async ({ expect }) => {
	const mf = new Miniflare({
		cf: {
			myFakeField: "test",
		},
		host: "::1",
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get('CF-Connecting-IP')) } }"
					),
				},
			},
		],
	});
	useDispose(mf);

	const ip = await mf.dispatchFetch("http://example.com/");
	expect(await ip.text()).toEqual("::1");
});

test("Miniflare: CF-Connecting-IP is preserved when present", async ({
	expect,
}) => {
	const mf = new Miniflare({
		cf: {
			myFakeField: "test",
		},
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get('CF-Connecting-IP')) } }"
					),
				},
			},
		],
	});
	useDispose(mf);

	const ip = await mf.dispatchFetch("http://example.com/", {
		headers: {
			"CF-Connecting-IP": "128.0.0.1",
		},
	});
	expect(await ip.text()).toEqual("128.0.0.1");
});

// regression test for https://github.com/cloudflare/workers-sdk/issues/7924
// The "server" service just returns the value of the CF-Connecting-IP header which would normally be added by Miniflare. If you send a request to with no such header, Miniflare will add one.
// The "client" service makes an outbound request with a fake CF-Connecting-IP header to the "server" service. If the outbound stripping happens then this header will not make it to the "server" service
// so its response will contain the header added by Miniflare. If the stripping is turned off then the response from the "server" service will contain the fake header.
test("Miniflare: strips CF-Connecting-IP", async ({ expect }) => {
	const server = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get(`CF-Connecting-IP`)) } }"
					),
				},
			},
		],
	});
	const serverUrl = await server.ready;

	const client = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request) { return fetch('${serverUrl.href}', {headers: {"CF-Connecting-IP":"fake-value"}}) } }`
					),
				},
			},
		],
	});
	useDispose(client);
	useDispose(server);

	const landingPage = await client.dispatchFetch("http://example.com/");
	// The CF-Connecting-IP header value of "fake-value" should be stripped by Miniflare, and should be replaced with a generic 127.0.0.1
	expect(await landingPage.text()).not.toEqual("fake-value");
});

test("Miniflare: does not strip CF-Connecting-IP when configured", async ({
	expect,
}) => {
	const server = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get(`CF-Connecting-IP`)) } }"
					),
				},
			},
		],
	});
	const serverUrl = await server.ready;

	const client = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request) { return fetch('${serverUrl.href}', {headers: {"CF-Connecting-IP":"fake-value"}}) } }`
					),
				},
				dev: {
					stripCfConnectingIp: false,
				},
			},
		],
	});
	useDispose(client);
	useDispose(server);

	const landingPage = await client.dispatchFetch("http://example.com/");
	expect(await landingPage.text()).toEqual("fake-value");
});

// Test for https://github.com/cloudflare/workers-sdk/issues/4367
// The CF-Worker header should be added to outbound fetch requests to match production behavior
test("Miniflare: adds CF-Worker header to outbound requests with zone option", async ({
	expect,
}) => {
	const server = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get(`CF-Worker`)) } }"
					),
				},
			},
		],
	});
	const serverUrl = await server.ready;

	const client = new Miniflare({
		workers: [
			{
				config: {
					name: "my-worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request) { return fetch('${serverUrl.href}') } }`
					),
				},
				dev: {
					zone: "my-zone.example.com",
				},
			},
		],
	});
	useDispose(client);
	useDispose(server);

	const response = await client.dispatchFetch("http://example.com/");
	// The CF-Worker header should be set to the zone value when provided
	expect(await response.text()).toEqual("my-zone.example.com");
});

test("Miniflare: CF-Worker header defaults to worker-name.example.com when zone not set", async ({
	expect,
}) => {
	const server = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get(`CF-Worker`)) } }"
					),
				},
			},
		],
	});
	const serverUrl = await server.ready;

	const client = new Miniflare({
		// No zone set, should default to `${worker-name}.example.com`
		workers: [
			{
				config: {
					name: "my-worker",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request) { return fetch('${serverUrl.href}') } }`
					),
				},
			},
		],
	});
	useDispose(client);
	useDispose(server);

	const response = await client.dispatchFetch("http://example.com/");
	// The CF-Worker header should default to `${worker-name}.example.com` when no zone is specified
	expect(await response.text()).toEqual("my-worker.example.com");
});

test("Miniflare: CF-Worker header defaults to worker.example.com when neither zone nor name set", async ({
	expect,
}) => {
	const server = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						"export default { fetch(request) { return new Response(request.headers.get(`CF-Worker`)) } }"
					),
				},
			},
		],
	});
	const serverUrl = await server.ready;

	const client = new Miniflare({
		// No zone set, and no name. In the old flat format `name` could be
		// undefined; the new schema requires it, so "unnamed" is represented as
		// `name: ""`. `getGlobalOutbound` uses `config.name || "worker"` (falsy
		// check) so an empty name still defaults to "worker.example.com".
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request) { return fetch('${serverUrl.href}') } }`
					),
				},
			},
		],
	});
	useDispose(client);
	useDispose(server);

	const response = await client.dispatchFetch("http://example.com/");
	// The CF-Worker header should default to "worker.example.com" when neither zone nor name is specified
	expect(await response.text()).toEqual("worker.example.com");
});

test("Miniflare: can use module fallback service", async ({ expect }) => {
	const modulesRoot = "/";
	const modules: Record<string, Omit<Worker_Module, "name">> = {
		"/virtual/a.mjs": {
			esModule: `
			import { b } from "./dir/b.mjs";
			export default "a" + b;
			`,
		},
		"/virtual/dir/b.mjs": {
			esModule: 'export { default as b } from "./c.cjs";',
		},
		"/virtual/dir/c.cjs": {
			commonJsModule: 'module.exports = "c" + require("./sub/d.cjs");',
		},
		"/virtual/dir/sub/d.cjs": {
			commonJsModule: 'module.exports = "d";',
		},
	};

	const mf = new Miniflare({
		host: "localhost",
		unsafeModuleFallbackService(request) {
			const resolveMethod = request.headers.get("X-Resolve-Method");
			assert(resolveMethod === "import" || resolveMethod === "require");
			const url = new URL(request.url);
			const specifier = url.searchParams.get("specifier");
			assert(specifier !== null);
			const maybeModule = modules[specifier];
			if (maybeModule === undefined) {
				return new Response(null, { status: 404 });
			}
			const name = path.posix.relative(modulesRoot, specifier);
			return new Response(JSON.stringify({ name, ...maybeModule }));
		},
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					// `export_commonjs_default` became the default on 2022-10-31, so
					// it's already active at this compat date and must not be set
					// explicitly (workerd rejects already-default flags).
					triggers: [{ type: "fetch", pattern: "*/a" }],
					// Module name (record key) mirrors the old workerd name, which was
					// `path` relative to `modulesRoot` ("/"), i.e. "virtual/index.mjs".
					manifest: {
						mainModule: "virtual/index.mjs",
						modulesRoot: "/",
						modules: {
							"virtual/index.mjs": {
								type: "esm",
								contents: `
							import a from "./a.mjs";
							export default {
								async fetch() {
									return new Response(a);
								}
							}
						`,
							},
						},
					},
				},
				dev: {
					useModuleFallbackService: true,
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/b" }],
					manifest: {
						mainModule: "virtual/index.mjs",
						modulesRoot: "/",
						modules: {
							"virtual/index.mjs": {
								type: "esm",
								contents: `
							export default {
								async fetch() {
									try {
										await import("./a.mjs");
										return new Response(null, { status: 204 });
									} catch (e) {
										return new Response(String(e), { status: 500 });
									}
								}
							}
						`,
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost/a");
	expect(await res.text()).toBe("acd");

	// Check fallback service ignored if not explicitly enabled
	res = await mf.dispatchFetch("http://localhost/b");
	expect(res.status).toBe(500);
	expect(await res.text()).toBe('Error: No such module "virtual/a.mjs".');
});

test("Miniflare: can use module fallback service with V2 protocol", async ({
	expect,
}) => {
	// V2 protocol uses file:// URLs instead of paths
	// Module keys are paths (without the /bundle prefix that workerd adds)
	const modules: Record<string, Omit<Worker_Module, "name">> = {
		"/virtual/a.mjs": {
			esModule: `
			import { b } from "./dir/b.mjs";
			export default "a" + b;
			`,
		},
		"/virtual/dir/b.mjs": {
			esModule: 'export { default as b } from "./c.cjs";',
		},
		"/virtual/dir/c.cjs": {
			commonJsModule: 'module.exports = "c" + require("./sub/d.cjs");',
		},
		"/virtual/dir/sub/d.cjs": {
			commonJsModule: 'module.exports = "d";',
		},
	};

	const mf = new Miniflare({
		async unsafeModuleFallbackService(request) {
			// V2 protocol uses POST with JSON body instead of GET with query params
			assert(request.method === "POST", "V2 protocol should use POST method");

			const body = await request.json();
			assertIsV2ModuleFallbackProtocol(body);

			assert(
				body.type === "import" || body.type === "require",
				`Expected type to be "import" or "require", got "${body.type}"`
			);
			assert(
				body.specifier.startsWith("file://"),
				`V2 specifier should be a file:// URL, got "${body.specifier}"`
			);

			// V2 specifier is a file:// URL like "file:///bundle/virtual/a.mjs"
			// Extract the path and strip the "/bundle" prefix to match our modules map
			const specifierUrl = new URL(body.specifier);
			const modulePath = specifierUrl.pathname.replace(/^\/bundle/, "");
			const maybeModule = modules[modulePath];
			if (maybeModule === undefined) {
				return new Response(null, { status: 404 });
			}

			// V2 protocol expects name to match the full URL specifier
			return Response.json({ name: body.specifier, ...maybeModule });
		},
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					// `export_commonjs_default` (default since 2022-10-31) dropped;
					// `new_module_registry` is experimental so must stay.
					compatibilityFlags: ["new_module_registry"],
					triggers: [{ type: "fetch", pattern: "*/a" }],
					// Module name (record key) mirrors the old workerd name, which was
					// `path` relative to `modulesRoot` ("/"), i.e. "virtual/index.mjs".
					manifest: {
						mainModule: "virtual/index.mjs",
						modulesRoot: "/bundle",
						modules: {
							"virtual/index.mjs": {
								type: "esm",
								contents: `
							import a from "./a.mjs";
							export default {
								async fetch() {
									return new Response(a);
								}
							}
						`,
							},
						},
					},
				},
				dev: {
					useModuleFallbackService: true,
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("http://localhost/a");
	expect(await res.text()).toBe("acd");
});

test("Miniflare: respects rootPath for path-valued options", async ({
	expect,
}) => {
	const tmp = await useTmp();
	const aPath = path.join(tmp, "a");
	const bPath = path.join(tmp, "b");
	await fs.mkdir(aPath);
	await fs.mkdir(bPath);
	await fs.writeFile(path.join(aPath, "1.txt"), "one text");
	await fs.writeFile(path.join(aPath, "1.bin"), "one data");
	await fs.writeFile(path.join(aPath, "add.wasm"), ADD_WASM_MODULE);
	await fs.writeFile(path.join(bPath, "2.txt"), "two text");
	await fs.writeFile(path.join(tmp, "3.txt"), "three text");
	const mf = new Miniflare({
		resourcePersistencePath: tmp,
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/a" }],
				},
				dev: { rootPath: aPath },
				legacy: {
					textBlobBindings: { TEXT: "1.txt" },
					dataBlobBindings: { DATA: "1.bin" },
					wasmBindings: { ADD: "add.wasm" },
					// WASM bindings aren't supported by modules workers
					serviceWorkerScript: `addEventListener("fetch", (event) => {
						event.respondWith(Response.json({
							text: TEXT,
							data: new TextDecoder().decode(DATA),
							result: new WebAssembly.Instance(ADD).exports.add(1, 2)
						}));
					});`,
				},
			},
			{
				config: {
					name: "b",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/b" }],
				},
				dev: { rootPath: bPath },
				legacy: {
					textBlobBindings: { TEXT: "2.txt" },
					sitePath: ".",
					serviceWorkerScript: `addEventListener("fetch", (event) => {
						event.respondWith(Response.json({
							text: TEXT,
							manifest: Object.keys(__STATIC_CONTENT_MANIFEST)
						}));
					});`,
				},
			},
			{
				config: {
					name: "c",
					compatibilityDate: "2025-05-01",
					triggers: [{ type: "fetch", pattern: "*/c" }],
					manifest: singleModuleManifest(`export default {
						async fetch(request, env, ctx) {
							await env.NAMESPACE.put("key", "value");
							return Response.json({ text: env.TEXT });
						}
					}`),
					env: { NAMESPACE: { type: "kv", id: "namespace" } },
				},
				dev: { rootPath: tmp },
				legacy: { textBlobBindings: { TEXT: "3.txt" } },
			},
		],
	});
	useDispose(mf);

	let res = await mf.dispatchFetch("http://localhost/a");
	expect(await res.json()).toEqual({
		text: "one text",
		data: "one data",
		result: 3,
	});
	res = await mf.dispatchFetch("http://localhost/b");
	expect(await res.json()).toEqual({
		text: "two text",
		manifest: ["2.txt"],
	});
	res = await mf.dispatchFetch("http://localhost/c");
	expect(await res.json()).toEqual({
		text: "three text",
	});
	expect(existsSync(path.join(tmp, "kv", "namespace"))).toBe(true);

	// Check persisted KV data survives an options reload
	await mf.setOptions({
		resourcePersistencePath: tmp,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
						async fetch(request, env, ctx) {
							return new Response(await env.NAMESPACE.get("key"));
						}
					}`),
					env: { NAMESPACE: { type: "kv", id: "namespace" } },
				},
				dev: { rootPath: tmp },
			},
		],
	});
	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("value");

	// Check only resolves root path once for single worker options (with relative
	// root path)
	useCwd(tmp);
	await mf.setOptions({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
				},
				dev: { rootPath: path.join(tmp, "a") },
				legacy: {
					textBlobBindings: { TEXT: "1.txt" },
					serviceWorkerScript:
						'addEventListener("fetch", (event) => event.respondWith(new Response(TEXT)));',
				},
			},
		],
	});
	res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("one text");
});

test("Miniflare: custom Node service binding", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
		export default {
			fetch(request, env) {
				return env.CUSTOM.fetch(request, {
					headers: {
						"custom-header": "foo"
					}
				});
			}
		}`),
					env: {
						CUSTOM: {
							type: "node-handler",
							handler: (req, res) => {
								res.end(
									`Response from custom Node service binding. The value of "custom-header" is "${req.headers["custom-header"]}".`
								);
							},
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	const response = await mf.dispatchFetch("http://localhost");
	const text = await response.text();
	expect(text).toBe(
		`Response from custom Node service binding. The value of "custom-header" is "foo".`
	);
});

test("Miniflare: custom Node outbound service", async ({ expect }) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`
		export default {
			fetch(request, env) {
				return fetch(request, {
					headers: {
						"custom-header": "foo"
					}
				});
			}
		}`),
				},
				dev: {
					outboundService: {
						type: "node-handler",
						handler: (req, res) => {
							res.end(
								`Response from custom Node outbound service. The value of "custom-header" is "foo".`
							);
						},
					},
				},
			},
		],
	});
	useDispose(mf);

	const response = await mf.dispatchFetch("http://localhost");
	const text = await response.text();
	expect(text).toBe(
		`Response from custom Node outbound service. The value of "custom-header" is "foo".`
	);
});

test("Miniflare: setOptions: can restart workerd multiple times in succession", async ({
	expect,
}) => {
	// Regression test for https://github.com/cloudflare/workers-sdk/issues/11675
	// EBADF errors can occur when spawning a new workerd process if the stdio
	// pipes from the previous process are not properly cleaned up. This is
	// especially relevant when other parts of the system (like worker_threads
	// used by Miniflare or other Vite plugins) are also managing file descriptors.
	// While this test doesn't reliably reproduce the race condition, it validates
	// that the restart mechanism works correctly after the fix.
	const mf = new Miniflare({
		port: 0,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return new Response("version 1");
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	// First request to ensure initial startup is complete
	let res = await mf.dispatchFetch("http://localhost");
	expect(await res.text()).toBe("version 1");

	// Perform multiple rapid setOptions calls to trigger workerd restarts.
	// This tests that the stdio pipe cleanup in dispose() works correctly.
	for (let i = 2; i <= 5; i++) {
		await mf.setOptions({
			port: 0,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						manifest: singleModuleManifest(`export default {
				fetch() {
					return new Response("version ${i}");
				}
			}`),
					},
				},
			],
		});
		res = await mf.dispatchFetch("http://localhost");
		expect(await res.text()).toBe(`version ${i}`);
	}
});

test("Miniflare: MINIFLARE_WORKERD_CONFIG_DEBUG controls workerd config file creation", async ({
	expect,
	onTestFinished,
}) => {
	const originalEnv = process.env.MINIFLARE_WORKERD_CONFIG_DEBUG;
	const configFilePath = "workerd-config.json";

	// Clean up any existing config file
	if (existsSync(configFilePath)) {
		await fs.unlink(configFilePath);
	}

	onTestFinished(async () => {
		if (originalEnv === undefined) {
			delete process.env.MINIFLARE_WORKERD_CONFIG_DEBUG;
		} else {
			process.env.MINIFLARE_WORKERD_CONFIG_DEBUG = originalEnv;
		}
		if (existsSync(configFilePath)) {
			await fs.unlink(configFilePath);
		}
	});

	// ensure the config file is not created without the flag
	delete process.env.MINIFLARE_WORKERD_CONFIG_DEBUG;
	let mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return new Response("Hello World");
			}
		}`),
				},
			},
		],
	});
	// Trigger workerd config serialization by dispatching a request
	let response = await mf.dispatchFetch("http://localhost");
	// seems like miniflare doesn't like it if you don't read the response
	await response.text();
	// config file should not be created when MINIFLARE_WORKERD_CONFIG_DEBUG is not set
	expect(existsSync(configFilePath)).toBe(false);
	await mf.dispose();

	// ensure the config file is created with the flag
	process.env.MINIFLARE_WORKERD_CONFIG_DEBUG = configFilePath;
	mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			fetch() {
				return new Response("Hello World");
			}
		}`),
				},
			},
		],
	});
	response = await mf.dispatchFetch("http://localhost");
	await response.text();
	// workerd-config.json should be created when MINIFLARE_WORKERD_CONFIG_DEBUG=true
	expect(existsSync(configFilePath)).toBe(true);
	await mf.dispose();
});

// https://github.com/cloudflare/workers-sdk/issues/13013
test("Miniflare: dispatchFetch handles POST/PUT with non-2xx status", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request) {
				const url = new URL(request.url);
				const status = parseInt(url.searchParams.get("status") ?? "200");
				return Response.json(
					{ method: request.method, status },
					{ status }
				);
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	// GET + non-2xx (worked before the fix too)
	for (const status of [400, 401, 403, 404, 500]) {
		const res = await mf.dispatchFetch(`http://localhost/?status=${status}`);
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual({ method: "GET", status });
	}

	// POST + 2xx
	for (const status of [200, 201]) {
		const res = await mf.dispatchFetch(`http://localhost/?status=${status}`, {
			method: "POST",
			body: JSON.stringify({ data: "test" }),
		});
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual({ method: "POST", status });
	}

	// POST + non-2xx (previously threw "fetch failed" due to undici bug)
	for (const status of [400, 401, 403, 404, 500]) {
		const res = await mf.dispatchFetch(`http://localhost/?status=${status}`, {
			method: "POST",
			body: JSON.stringify({ data: "test" }),
		});
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual({ method: "POST", status });
	}

	// PUT + non-2xx (also affected by the same bug)
	for (const status of [400, 401, 403, 404, 500]) {
		const res = await mf.dispatchFetch(`http://localhost/?status=${status}`, {
			method: "PUT",
			body: JSON.stringify({ data: "test" }),
		});
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual({ method: "PUT", status });
	}
});

test("Miniflare: dispatchFetch() preserves request body length", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			async fetch(request, env) {
				await env.BUCKET.put("key", request.body);
				const object = await env.BUCKET.get("key");
				return Response.json({
					contentLength: request.headers.get("Content-Length"),
					body: await object.text(),
				});
			}
		}`),
					env: { BUCKET: { type: "r2", name: "BUCKET" } },
				},
			},
		],
	});
	useDispose(mf);

	// `R2Bucket#put()` requires a known length, as it does for requests with a
	// `Content-Length` in production
	let res = await mf.dispatchFetch("http://localhost/", {
		method: "PUT",
		body: "value",
	});
	expect(await res.json()).toEqual({ contentLength: "5", body: "value" });

	res = await mf.dispatchFetch(
		new Request("http://localhost/", { method: "PUT", body: "request" })
	);
	expect(await res.json()).toEqual({ contentLength: "7", body: "request" });
});

test("Miniflare: dispatchFetch() replays a known-length body after HTTP 421", async ({
	expect,
}) => {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(`export default {
			attempt: 0,
			async fetch(request) {
				const body = await request.text();
				const attempt = ++this.attempt;
				return Response.json({ attempt, length: request.headers.get("content-length"), body }, {
					status: attempt === 1 ? 421 : 200,
				});
			}
		}`),
				},
			},
		],
	});
	useDispose(mf);

	const res = await mf.dispatchFetch("https://alias.test/", {
		method: "POST",
		body: "{}",
		redirect: "manual",
	});
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({ attempt: 2, length: "2", body: "{}" });
});
