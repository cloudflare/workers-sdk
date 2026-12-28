import http from "node:http";
import zlib from "node:zlib";
import { Miniflare } from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose } from "../../test-shared";

// A Worker that streams html: two chunks now, one straight after the other,
// and the last after `SECOND_CHUNK_DELAY` ms. With
// `X-Content-Encoding`, it sends the html already encoded and flushed chunk by
// chunk, like an origin whose response the Worker passes through.
const SECOND_CHUNK_DELAY = 2_000;

const WORKER_SCRIPT = `
import zlib from "node:zlib";
export default {
	async fetch(request) {
		const contentEncoding = request.headers.get("X-Content-Encoding");
		const { readable, writable } = new TransformStream();
		const writer = writable.getWriter();
		const compressor =
			contentEncoding === "gzip" ? zlib.createGzip()
			: contentEncoding === "br" ? zlib.createBrotliCompress()
			: undefined;
		compressor?.on("data", (chunk) => writer.write(new Uint8Array(chunk)));
		compressor?.on("end", () => writer.close());
		const write = (text) =>
			compressor
				? new Promise((resolve) => { compressor.write(text); compressor.flush(resolve); })
				: writer.write(new TextEncoder().encode(text));
		(async () => {
			await write("<p>first</p>");
			await write("<p>next</p>");
			await new Promise((resolve) => setTimeout(resolve, ${SECOND_CHUNK_DELAY}));
			await write("<p>second</p>");
			compressor ? compressor.end() : await writer.close();
		})();
		return new Response(readable, {
			encodeBody: "manual",
			headers: {
				"Content-Type": "text/html",
				...(contentEncoding ? { "Content-Encoding": contentEncoding } : {}),
			},
		});
	},
};
`;

const decoders = {
	gzip: () => zlib.createGunzip(),
	br: () => zlib.createBrotliDecompress(),
};

// Requests `url` and resolves with the decoded text received so far once it
// contains `text`, and with a promise of the whole decoded text
function readUntil(
	url: URL,
	headers: Record<string, string>,
	text: string
): Promise<{
	contentEncoding: string | undefined;
	received: string;
	whole: Promise<string>;
}> {
	return new Promise((resolve, reject) => {
		const request = http.get(url, { headers }, (response) => {
			const contentEncoding = response.headers["content-encoding"];
			const createDecoder = decoders[contentEncoding as keyof typeof decoders];
			const decoder: NodeJS.ReadableStream = createDecoder
				? response.pipe(createDecoder())
				: response;
			let received = "";
			let resolved = false;
			const whole = new Promise<string>((resolveWhole) =>
				decoder.on("end", () => resolveWhole(received))
			);
			decoder.on("data", (chunk: Buffer) => {
				received += chunk.toString();
				if (!resolved && received.includes(text)) {
					resolved = true;
					resolve({ contentEncoding, received, whole });
				}
			});
			decoder.on("error", reject);
		});
		request.on("error", reject);
	});
}

// https://github.com/cloudflare/workers-sdk/issues/6577
// https://github.com/cloudflare/workers-sdk/issues/8004
describe("streaming compressed responses", () => {
	test.for([
		// [the client's Accept-Encoding, the Worker's Content-Encoding, expected]
		["gzip", undefined, "gzip"],
		["br", undefined, "br"],
		["br", "gzip", "br"],
		["gzip", "br", "gzip"],
	] as const)(
		"Accept-Encoding: %s, Content-Encoding: %s is compressed as %s as it streams",
		async ([acceptEncoding, contentEncoding, expected], { expect }) => {
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-05-01",
							compatibilityFlags: ["nodejs_compat"],
							manifest: singleModuleManifest(WORKER_SCRIPT),
						},
					},
				],
			});
			useDispose(mf);
			const url = await mf.ready;

			const start = Date.now();
			const first = await readUntil(
				url,
				{
					"Accept-Encoding": acceptEncoding,
					...(contentEncoding ? { "X-Content-Encoding": contentEncoding } : {}),
				},
				"<p>next</p>"
			);

			// The chunks written straight away arrive long before the Worker writes
			// the last one, though Miniflare batches their flushes
			// https://github.com/cloudflare/workers-sdk/issues/17889
			expect(Date.now() - start).toBeLessThan(SECOND_CHUNK_DELAY / 2);
			expect(first.contentEncoding).toBe(expected);
			expect(first.received).toBe("<p>first</p><p>next</p>");
			expect(await first.whole).toBe("<p>first</p><p>next</p><p>second</p>");
		}
	);
});
