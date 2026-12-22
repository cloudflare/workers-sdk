import { randomBytes } from "node:crypto";
import zlib from "node:zlib";
import { Miniflare } from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose, useServer } from "../../test-shared";
import type { RequestListener } from "node:http";

const html = "<p>Hello from a compressed origin</p>".repeat(50);
const encoders = new Map([
	["zstd", zlib.zstdCompressSync],
	["br", zlib.brotliCompressSync],
	["gzip", zlib.gzipSync],
]);

function originHandler(
	seen: (string | undefined)[],
	uppercase = false
): RequestListener {
	return (request, response) => {
		const acceptEncoding = request.headers["accept-encoding"];
		seen.push(acceptEncoding);
		const path = new URL(request.url ?? "/", "http://localhost").pathname;
		const offered = path === "/range" ? ["gzip"] : ["zstd", "br", "gzip"];
		const codings = (acceptEncoding ?? "")
			.split(",")
			.map((item) => item.trim());
		const coding = offered.find((item) => codings.includes(item));
		const data = Buffer.from(html);
		const representation = (coding && encoders.get(coding)?.(data)) || data;
		const partial =
			path === "/range" && request.headers.range === "bytes=10-19";
		const body = partial ? representation.subarray(10, 20) : representation;
		response.writeHead(partial ? 206 : 200, {
			"Content-Type": "text/html",
			"Content-Length": body.length,
			...(coding
				? { "Content-Encoding": uppercase ? coding.toUpperCase() : coding }
				: {}),
			...(partial
				? { "Content-Range": `bytes 10-19/${representation.length}` }
				: {}),
		});
		response.end(body);
	};
}

function useWorker(
	compatibilityDate: string,
	compatibilityFlags?: string[],
	handler?: RequestListener
) {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate,
					compatibilityFlags,
					manifest: singleModuleManifest(`export default {
						async fetch(request) {
							const { origin, acceptEncoding, headers, passthrough } = await request.json();
							const response = await fetch(origin, {
								headers: {
									...headers,
									...(acceptEncoding === null ? {} : { "Accept-Encoding": acceptEncoding }),
								},
							});
							if (passthrough === "pause") {
								const reader = response.body.getReader();
								await reader.read();
								await scheduler.wait(400);
								await reader.cancel();
								return new Response("cancelled");
							}
							if (passthrough) return response;
							const contentEncoding = response.headers.get("Content-Encoding");
							const contentRange = response.headers.get("Content-Range");
							return Response.json({
								contentEncoding,
								contentLength: response.headers.get("Content-Length"),
								...(contentRange === null ? {} : { contentRange, status: response.status }),
								...await (contentEncoding === "GZIP" || contentEncoding === "BR"
									? response.arrayBuffer().then(data => Array.from(new Uint8Array(data)))
									: response.text()).then(body => ({ body }), error => ({ error: String(error) })),
							});
						}
					}`),
				},
				dev: handler
					? { outboundService: { type: "node-handler", handler } }
					: undefined,
			},
		],
	});
	useDispose(mf);
	return (
		origin: URL | string,
		acceptEncoding: string | null,
		headers: Record<string, string> = {},
		passthrough: boolean | "pause" = false
	) =>
		mf.dispatchFetch("http://localhost", {
			method: "POST",
			headers: { "Accept-Encoding": "gzip" },
			body: JSON.stringify({
				origin: String(origin),
				acceptEncoding,
				headers,
				passthrough,
			}),
		});
}

describe("outbound Accept-Encoding", () => {
	test.for([
		["GZIP", zlib.gzipSync, "\0junk"],
		["BR", zlib.brotliCompressSync, "junk"],
	] as const)(
		"does not mistake decoder EOF for origin EOF on %s",
		async ([coding, encode, suffix], { expect }) => {
			const encoded = Buffer.concat([encode("hello"), Buffer.from(suffix)]);
			const { http } = await useServer((request, response) => {
				const short = request.url === "/short";
				response.writeHead(200, {
					"Content-Encoding": coding,
					"Content-Length": encoded.length + (short ? 10 : 0),
				});
				if (short) {
					response.write(encoded, () => response.socket?.end());
				} else {
					response.end(encoded);
				}
			});
			const fetchFromWorker = useWorker("2025-05-01");
			const complete = await fetchFromWorker(http, "identity");
			expect(await complete.json()).toEqual({
				contentEncoding: null,
				contentLength: null,
				body: "hello",
			});
			const short = await fetchFromWorker(new URL("/short", http), "identity");
			expect(await short.json()).toMatchObject({ error: expect.any(String) });
		}
	);

	test("decodes every gzip member when the origin labels it GZIP", async ({
		expect,
	}) => {
		const encoded = Buffer.concat([
			zlib.gzipSync("hello"),
			zlib.gzipSync("world"),
		]);
		const { http } = await useServer((_request, response) => {
			response.writeHead(200, {
				"Content-Encoding": "GZIP",
				"Content-Length": encoded.length,
			});
			response.end(encoded);
		});
		const fetchFromWorker = useWorker("2025-05-01");
		const decoded = await fetchFromWorker(http, "identity");
		expect(await decoded.json()).toEqual({
			contentEncoding: null,
			contentLength: null,
			body: "helloworld",
		});
		const accepted = await fetchFromWorker(http, "gzip");
		expect(await accepted.json()).toEqual({
			contentEncoding: "GZIP",
			contentLength: String(encoded.length),
			body: Array.from(encoded),
		});
	});

	test.for(["GZIP", "BR"] as const)(
		"applies backpressure and cancels a paused %s response",
		async (coding, { expect }) => {
			const data = randomBytes(32 * 1024 * 1024);
			const encoded =
				coding === "GZIP"
					? zlib.gzipSync(data, { level: 0 })
					: zlib.brotliCompressSync(data, {
							params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 0 },
						});
			let bytesWritten = 0;
			const closed = Promise.withResolvers<void>();
			const { http } = await useServer((_request, response) => {
				response.writeHead(200, {
					"Content-Encoding": coding,
					"Content-Length": encoded.length,
				});
				response.once("close", closed.resolve);
				function send() {
					while (!response.destroyed && bytesWritten < encoded.length) {
						const chunk = encoded.subarray(
							bytesWritten,
							bytesWritten + 64 * 1024
						);
						bytesWritten += chunk.length;
						if (!response.write(chunk)) {
							response.once("drain", send);
							return;
						}
					}
					response.end();
				}
				send();
			});
			const fetchFromWorker = useWorker("2025-05-01");
			const response = await fetchFromWorker(http, "identity", {}, "pause");
			expect(await response.text()).toBe("cancelled");
			await closed.promise;
			expect(bytesWritten).toBeGreaterThan(0);
			expect(bytesWritten).toBeLessThan(encoded.length / 2);
		}
	);

	test.for([
		["2025-05-01", [], "gzip, br", "br"],
		["2024-01-01", ["brotli_content_encoding"], "gzip, br", "br"],
		["2024-01-01", [], "gzip", "gzip"],
		["2025-05-01", ["no_brotli_content_encoding"], "gzip", "gzip"],
	] as const)(
		"negotiates HTTPS compression with date %s and flags %j",
		async ([date, flags, originEncoding, coding], { expect }) => {
			const seen: (string | undefined)[] = [];
			const fetchFromWorker = useWorker(date, [...flags], originHandler(seen));
			const origin = "https://origin.example/";
			for (const acceptEncoding of [
				null,
				"",
				"identity",
				"zstd",
				"*",
				"*;q=0",
				"br;q=0, gzip;q=0",
			]) {
				const response = await fetchFromWorker(origin, acceptEncoding);
				expect(seen.at(-1)).toBe(originEncoding);
				expect(await response.json(), String(acceptEncoding)).toEqual({
					contentEncoding: null,
					contentLength: null,
					body: html,
				});
			}
			const response = await fetchFromWorker(
				origin,
				"zstd, gzip;q=0.5, BR; q=0.3"
			);
			expect(seen.at(-1)).toBe(originEncoding);
			expect(await response.json()).toMatchObject({
				contentEncoding: coding,
				body: html,
			});
		}
	);

	test("requests gzip from HTTP origins and only retains an accepted coding", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const { http } = await useServer(originHandler(seen));
		const fetchFromWorker = useWorker("2025-05-01");
		for (const [acceptEncoding, contentEncoding] of [
			["zstd", null],
			["br", null],
			["zstd, br, gzip", "gzip"],
			["GZIP", "gzip"],
			["x-gzip", "gzip"],
			["gzip;q=0.000", null],
		] as const) {
			const response = await fetchFromWorker(http, acceptEncoding);
			expect(seen.at(-1)).toBe("gzip");
			expect(await response.json(), acceptEncoding).toMatchObject({
				contentEncoding,
				body: html,
			});
		}
		const passthrough = await fetchFromWorker(http, "gzip", {}, true);
		expect(await passthrough.text()).toBe(html);
		expect(passthrough.headers.get("MF-Content-Encoding")).toBe("gzip");
	});

	test.for([
		["https://origin.example/", "BR", zlib.brotliCompressSync],
		["http://origin.example/", "GZIP", zlib.gzipSync],
	] as const)(
		"decodes unaccepted %s responses labeled %s",
		async ([origin, coding, encode], { expect }) => {
			const fetchFromWorker = useWorker(
				"2025-05-01",
				[],
				originHandler([], true)
			);
			const unaccepted = await fetchFromWorker(origin, "identity");
			expect(await unaccepted.json()).toEqual({
				contentEncoding: null,
				contentLength: null,
				body: html,
			});

			const compressed = encode(Buffer.from(html));
			const accepted = await fetchFromWorker(origin, coding.toLowerCase());
			expect(await accepted.json()).toEqual({
				contentEncoding: coding,
				contentLength: String(compressed.length),
				body: Array.from(compressed),
			});
		}
	);

	test("preserves the encoding and offsets of a gzip byte range", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const { http } = await useServer(originHandler(seen));
		const fetchFromWorker = useWorker("2025-05-01");
		const result = await fetchFromWorker(new URL("/range", http), "identity", {
			Range: "bytes=10-19",
		});
		expect(await result.json()).toEqual({
			status: 206,
			contentEncoding: "gzip",
			contentRange: `bytes 10-19/${zlib.gzipSync(html).length}`,
			contentLength: "10",
			error: "TypeError: Gzip decompression failed.",
		});
		expect(seen).toEqual(["gzip"]);
	});

	test("preserves the caller's header for an HTTPS range request with Brotli enabled", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const fetchFromWorker = useWorker("2025-05-01", [], originHandler(seen));
		const result = await fetchFromWorker(
			"https://origin.example/",
			"br;q=0, gzip",
			{ Range: "bytes=0-100" }
		);
		expect(seen).toEqual(["br;q=0, gzip"]);
		expect(await result.json()).toMatchObject({
			contentEncoding: "gzip",
			body: html,
		});
	});

	test("requests gzip for an HTTPS range request without Brotli enabled", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const fetchFromWorker = useWorker(
			"2025-05-01",
			["no_brotli_content_encoding"],
			originHandler(seen)
		);
		const result = await fetchFromWorker(
			"https://origin.example/",
			"br;q=0, gzip",
			{ Range: "bytes=0-100" }
		);
		expect(seen).toEqual(["gzip"]);
		expect(await result.json()).toMatchObject({
			contentEncoding: "gzip",
			body: html,
		});
	});

	test("leaves Accept-Encoding unchanged on requests to a Miniflare entry worker", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const { http } = await useServer(originHandler(seen));
		const fetchFromWorker = useWorker("2025-05-01");
		const result = await fetchFromWorker(http, "hello", {
			"MF-Original-URL": http.href,
		});
		expect(seen).toEqual(["hello"]);
		expect(await result.json()).toMatchObject({
			contentEncoding: null,
			body: html,
		});
	});
});
