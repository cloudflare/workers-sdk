import zlib from "node:zlib";
import { Miniflare } from "miniflare";
import { test } from "vitest";
import { singleModuleManifest, useDispose, useServer } from "./test-shared";

// https://github.com/cloudflare/workers-sdk/issues/9522
//
// `Miniflare#dispatchFetch()` assumes `undici.fetch()` has decoded the response
// body, and so always moves `Content-Encoding` to `MF-Content-Encoding`. But
// `undici` only decodes the codings it knows (`gzip`, `deflate`, `br` and
// `zstd`). Any other coding reaches the caller still encoded, but without a
// `Content-Encoding` header, so clients read the encoded bytes as if they were
// the content.
//
// `compress` is a registered coding `undici` never decodes.
const undecodableCodings = ["compress"];

test.for(undecodableCodings)(
	"Miniflare: dispatchFetch() keeps Content-Encoding %s of a subrequest response it can't decode",
	async (coding, { expect }) => {
		// Stands in for an origin's encoded bytes: nothing between the origin and
		// the caller can decode them, so they must arrive unchanged
		const encodedBody = new Uint8Array([
			0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x05, 0x29, 0x00, 0x00, 0x68, 0x65, 0x6c,
			0x6c, 0x6f,
		]);
		const { http } = await useServer((req, res) => {
			res.writeHead(200, {
				"Content-Encoding": coding,
				"Content-Type": "text/plain",
				"Content-Length": encodedBody.byteLength,
			});
			res.end(encodedBody);
		});

		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-05-01",
						env: { UPSTREAM: { type: "text", value: http.href } },
						manifest: singleModuleManifest(`
						export default {
							async fetch(request, env) {
								// Proxy the origin's response through, as is
								return fetch(env.UPSTREAM, {
									headers: { "Accept-Encoding": "${coding}" },
								});
							}
						}
					`),
					},
				},
			],
		});
		useDispose(mf);

		const res = await mf.dispatchFetch("http://localhost", {
			headers: { "Accept-Encoding": coding },
		});
		const body = new Uint8Array(await res.arrayBuffer());

		// The body is still encoded...
		expect(body).toEqual(encodedBody);
		// ...so the response must still say how
		expect(res.headers.get("Content-Encoding")).toBe(coding);
	}
);

/**
 * Starts Miniflare with a Worker that returns the encoded bytes of
 * `env.BODY` as is, with the headers a request's `X-Test-*` headers ask for.
 */
async function useEncodedBodyWorker(body: Uint8Array) {
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: {
						BODY: { type: "text", value: Buffer.from(body).toString("base64") },
					},
					manifest: singleModuleManifest(`
						export default {
							async fetch(request, env) {
								const bytes = Uint8Array.from(atob(env.BODY), (c) => c.charCodeAt(0));
								const encoding = request.headers.get("X-Test-Encoding");
								const status = Number(request.headers.get("X-Test-Status") ?? 200);
								const headers = {
									"Content-Type": "application/octet-stream",
									"Content-Encoding": encoding,
								};
								if (status === 304) {
									return new Response(null, { status, headers });
								}
								headers["Content-Length"] = String(bytes.byteLength);
								// \`encodeBody: "manual"\` sends the bytes as they are
								return new Response(bytes, { status, headers, encodeBody: "manual" });
							}
						}
					`),
				},
			},
		],
	});
	useDispose(mf);
	return mf;
}

const decodedText = "hello ".repeat(100);

test("Miniflare: dispatchFetch() decodes a response, replacing both of its encoded headers", async ({
	expect,
}) => {
	const gzipped = zlib.gzipSync(decodedText);
	const mf = await useEncodedBodyWorker(gzipped);

	const res = await mf.dispatchFetch("http://localhost", {
		method: "GET",
		headers: { "X-Test-Encoding": "gzip" },
	});

	expect(await res.text()).toBe(decodedText);
	expect(res.headers.get("MF-Content-Encoding")).toBe("gzip");
	// Both described the encoded bytes, not the decoded body
	expect(res.headers.get("Content-Encoding")).toBe(null);
	expect(res.headers.get("Content-Length")).toBe(null);
});

test.for([
	// `undici` decodes the codings it lists, one after the other
	["zstd", () => zlib.zstdCompressSync(decodedText)],
	// The first coding applied is the first one listed
	["deflate, gzip", () => zlib.gzipSync(zlib.deflateSync(decodedText))],
] as const)(
	"Miniflare: dispatchFetch() decodes a %s response, replacing both of its encoded headers",
	async ([encoding, encode], { expect }) => {
		const encodedBody = encode();
		const mf = await useEncodedBodyWorker(encodedBody);

		const res = await mf.dispatchFetch("http://localhost", {
			// The Worker returns the coding it's asked for, whatever `Accept-Encoding`
			headers: { "X-Test-Encoding": encoding },
		});

		expect(await res.text()).toBe(decodedText);
		expect(res.headers.get("MF-Content-Encoding")).toBe(encoding);
		// Both described the encoded bytes, not the decoded body
		expect(res.headers.get("Content-Encoding")).toBe(null);
		expect(res.headers.get("Content-Length")).toBe(null);
	}
);

test.for([
	["HEAD", "gzip", 200],
	["GET", "br", 304],
] as const)(
	"Miniflare: dispatchFetch() keeps the headers of a %s %s response with status %i, as it has no body to decode",
	async ([method, encoding, status], { expect }) => {
		const mf = await useEncodedBodyWorker(zlib.gzipSync(decodedText));

		const res = await mf.dispatchFetch("http://localhost", {
			method,
			headers: {
				"X-Test-Encoding": encoding,
				"X-Test-Status": String(status),
			},
		});

		expect(await res.text()).toBe("");
		expect(res.headers.get("Content-Encoding")).toBe(encoding);
		expect(res.headers.get("MF-Content-Encoding")).toBe(null);
	}
);

test("Miniflare: dispatchFetch() keeps a stack of codings it can only partly decode as it was sent", async ({
	expect,
}) => {
	// `undici` can't decode `dcz`, so it leaves the whole stack alone
	const encodedBody = zlib.gzipSync(decodedText);
	const mf = await useEncodedBodyWorker(encodedBody);

	const res = await mf.dispatchFetch("http://localhost", {
		headers: { "X-Test-Encoding": "gzip, dcz" },
	});

	expect(new Uint8Array(await res.arrayBuffer())).toEqual(
		new Uint8Array(encodedBody)
	);
	expect(res.headers.get("Content-Encoding")).toBe("gzip, dcz");
	expect(res.headers.get("Content-Length")).toBe(
		String(encodedBody.byteLength)
	);
	expect(res.headers.get("MF-Content-Encoding")).toBe(null);
});
