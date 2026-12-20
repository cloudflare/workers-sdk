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

function originHandler(seen: (string | undefined)[]): RequestListener {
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
		const body = (coding && encoders.get(coding)?.(data)) || data;
		response.writeHead(path === "/range" ? 206 : 200, {
			"Content-Type": "text/html",
			"Content-Length": body.length,
			...(coding ? { "Content-Encoding": coding } : {}),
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
							if (passthrough) return response;
							return Response.json({
								contentEncoding: response.headers.get("Content-Encoding"),
								contentLength: response.headers.get("Content-Length"),
								body: await response.text(),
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
		passthrough = false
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

	test("does not remove the encoding from a partial response", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const { http } = await useServer(originHandler(seen));
		const fetchFromWorker = useWorker("2025-05-01");
		const result = await fetchFromWorker(new URL("/range", http), "identity", {
			Range: "bytes=0-100",
		});
		expect(await result.json()).toMatchObject({
			contentEncoding: "gzip",
			body: html,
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
