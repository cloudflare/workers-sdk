import zlib from "node:zlib";
import { Miniflare } from "miniflare";
import { describe, test } from "vitest";
import { decodableEncodings } from "../../../src/workers/core/accept-encoding";
import { singleModuleManifest, useDispose, useServer } from "../../test-shared";

describe("decodableEncodings()", () => {
	test.for([
		// [value, brotli, expected]
		["br, gzip", true, "br, gzip"],
		["gzip, deflate, br, zstd", true, "gzip, br"],
		["zstd, br, gzip", true, "br, gzip"],
		["zstd;q=1.0, br;q=0.9, gzip;q=0.8", true, "br;q=0.9, gzip;q=0.8"],
		["GZIP, Br", true, "GZIP, Br"],
		["zstd", true, "br, gzip"],
		["zstd", false, "gzip"],
		["br, zstd", false, "gzip"],
		["identity", true, "identity"],
		["", true, ""],
		["zstd, identity;q=0.5", true, "br, gzip, identity;q=0.5"],
		["zstd, br;q=0", true, "gzip, br;q=0"],
		["zstd;q=0, gzip", true, "zstd;q=0, gzip"],
		["*", true, "br, gzip"],
		["gzip, *;q=0.1", true, "gzip, br;q=0.1"],
		["*;q=0", true, "br;q=0, gzip;q=0"],
	] as const)(
		"%j (brotli: %j) becomes %j",
		([value, brotli, expected], { expect }) => {
			expect(decodableEncodings(value, brotli)).toBe(expected);
		}
	);

	test("returns the value itself when it needs no change", ({ expect }) => {
		const value = "br;q=1, gzip;q=0.5, identity";
		expect(decodableEncodings(value, true)).toBe(value);
	});
});

const html = "<p>Hello from an origin that prefers zstd</p>".repeat(50);

// An origin that serves the first coding it supports from the request's
// `Accept-Encoding`, in the order listed, as many origins prefer `zstd`
async function useOrigin(seen: (string | undefined)[]) {
	const { http } = await useServer((req, res) => {
		const acceptEncoding = req.headers["accept-encoding"];
		seen.push(acceptEncoding);
		const codings = (acceptEncoding ?? "")
			.split(",")
			.map((item) => item.split(";")[0].trim());
		const encoders: Record<string, (body: Buffer) => Buffer> = {
			zstd: zlib.zstdCompressSync,
			br: zlib.brotliCompressSync,
			gzip: zlib.gzipSync,
		};
		const coding = codings.find((coding) => coding in encoders);
		const body = Buffer.from(html);
		res.writeHead(200, {
			"Content-Type": "text/html",
			...(coding ? { "Content-Encoding": coding } : {}),
		});
		res.end(coding ? encoders[coding](body) : body);
	});
	return http;
}

function useWorker(compatibilityDate: string, compatibilityFlags?: string[]) {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate,
					compatibilityFlags,
					manifest: singleModuleManifest(`export default {
						async fetch(request) {
							const { origin, acceptEncoding, headers } = await request.json();
							const response = await fetch(origin, {
								headers: {
									...headers,
									...(acceptEncoding === null ? {} : { "Accept-Encoding": acceptEncoding }),
								},
							});
							return Response.json({
								contentEncoding: response.headers.get("Content-Encoding"),
								body: await response.text(),
							});
						}
					}`),
				},
			},
		],
	});
	useDispose(mf);
	return async (
		origin: URL,
		acceptEncoding: string | null,
		headers: Record<string, string> = {}
	) => {
		const response = await mf.dispatchFetch("http://localhost", {
			method: "POST",
			body: JSON.stringify({ origin: origin.href, acceptEncoding, headers }),
		});
		return (await response.json()) as {
			contentEncoding: string | null;
			body: string;
		};
	};
}

// https://github.com/cloudflare/workers-sdk/issues/9522
describe("outbound Accept-Encoding", () => {
	test("a Worker can read a response when it asks for zstd", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const origin = await useOrigin(seen);
		const fetchFromWorker = useWorker("2025-05-01");

		const result = await fetchFromWorker(origin, "zstd, br, gzip");

		expect(seen).toEqual(["br, gzip"]);
		expect(result).toEqual({ contentEncoding: "br", body: html });
	});

	test("asks only for gzip without brotli_content_encoding", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const origin = await useOrigin(seen);
		const fetchFromWorker = useWorker("2024-01-01");

		const result = await fetchFromWorker(origin, "zstd, br, gzip");

		expect(seen).toEqual(["gzip"]);
		expect(result).toEqual({ contentEncoding: "gzip", body: html });
	});

	test("asks for br with the brotli_content_encoding flag", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const origin = await useOrigin(seen);
		const fetchFromWorker = useWorker("2024-01-01", [
			"brotli_content_encoding",
		]);

		await fetchFromWorker(origin, "zstd, br, gzip");

		expect(seen).toEqual(["br, gzip"]);
	});

	test("leaves a decodable Accept-Encoding, or none, unchanged", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const origin = await useOrigin(seen);
		const fetchFromWorker = useWorker("2025-05-01");

		await fetchFromWorker(origin, "gzip;q=0.5, br");
		await fetchFromWorker(origin, "identity");
		const withoutHeader = await fetchFromWorker(origin, null);

		expect(seen.slice(0, 2)).toEqual(["gzip;q=0.5, br", "identity"]);
		expect(withoutHeader.body).toBe(html);
	});

	// wrangler's dev proxy forwards the browser's request to the user Worker's
	// entry worker, which records it as the client's Accept-Encoding
	test("leaves Accept-Encoding unchanged on requests to a Miniflare entry worker", async ({
		expect,
	}) => {
		const seen: (string | undefined)[] = [];
		const origin = await useOrigin(seen);
		const fetchFromWorker = useWorker("2025-05-01");

		await fetchFromWorker(origin, "hello", { "MF-Original-URL": origin.href });

		expect(seen).toEqual(["hello"]);
	});
});
