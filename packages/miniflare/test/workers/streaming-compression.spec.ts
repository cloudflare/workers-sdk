import zlib from "node:zlib";
import { afterEach, describe, test, vi } from "vitest";

// Imported by a path tsc doesn't follow, so the node-side tsconfig, whose
// `exclude` covers `src/workers/**`, doesn't type-check worker source
const modulePath = "../../src/workers/core/streaming-compression";
const { createStreamingCompression } = (await import(
	/* @vite-ignore */ modulePath
)) as {
	createStreamingCompression(
		encoding: "gzip" | "br"
	): TransformStream<Uint8Array, Uint8Array>;
};

// https://github.com/cloudflare/workers-sdk/issues/17889
// Flushing the compressor after every chunk made large compressible responses
// many times slower to finish. Count flushes rather than time them.
const CHUNK_BYTES = 16 * 1024;
const CHUNKS = 1_000;

// Spies on the `flush()` that compressors of this encoding inherit
function spyOnFlush(encoding: "gzip" | "br") {
	const compressor =
		encoding === "gzip" ? zlib.createGzip() : zlib.createBrotliCompress();
	let owner = Object.getPrototypeOf(compressor);
	while (!Object.hasOwn(owner, "flush")) {
		owner = Object.getPrototypeOf(owner);
	}
	compressor.destroy();
	return vi.spyOn(owner, "flush");
}

async function drain(
	readable: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	for await (const chunk of readable) {
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

// Reads and decodes `readable` as a client would, as its chunks arrive
function decodeAsClient(
	encoding: "gzip" | "br",
	readable: ReadableStream<Uint8Array>
) {
	const decoder =
		encoding === "gzip" ? zlib.createGunzip() : zlib.createBrotliDecompress();
	let text = "";
	let waiter: { expected: string; resolve: (text: string) => void } | undefined;
	decoder.on("data", (data: Buffer) => {
		text += data.toString();
		if (waiter !== undefined && text.includes(waiter.expected)) {
			waiter.resolve(text);
			waiter = undefined;
		}
	});
	const reader = readable.getReader();
	const pump = (async () => {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				return;
			}
			decoder.write(value);
		}
	})();
	return {
		// Resolves with everything decoded so far, once it includes `expected`
		received(expected: string): Promise<string> {
			if (text.includes(expected)) {
				return Promise.resolve(text);
			}
			return new Promise((resolve) => (waiter = { expected, resolve }));
		},
		async stop() {
			await pump.catch(() => {});
		},
	};
}

describe("createStreamingCompression", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	test.for(["gzip", "br"] as const)(
		"%s does not flush the compressor for every chunk of a large body",
		async (encoding, { expect }) => {
			// A frozen clock means no time-based flush can fire, so the number of
			// flushes only depends on how the body is chunked
			vi.useFakeTimers({
				toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
			});
			const flush = spyOnFlush(encoding);
			const { readable, writable } = createStreamingCompression(encoding);
			const compressed = drain(readable);
			const writer = writable.getWriter();
			const chunk = new Uint8Array(CHUNK_BYTES).fill(120);
			for (let i = 0; i < CHUNKS; i++) {
				await writer.write(chunk);
			}
			await writer.close();
			const decoded =
				encoding === "gzip"
					? zlib.gunzipSync(await compressed)
					: zlib.brotliDecompressSync(await compressed);
			expect(decoded.byteLength).toBe(CHUNK_BYTES * CHUNKS);
			expect(decoded.every((byte) => byte === 120)).toBe(true);

			expect(flush.mock.calls.length).toBeLessThan(CHUNKS / 10);
			// Without the clock, a large enough body still flushes as it goes,
			// rather than holding everything after the first chunk until the end
			expect(flush.mock.calls.length).toBeGreaterThan(1);
		}
	);

	test.for(["gzip", "br"] as const)(
		"%s delivers the first chunk before the body ends",
		async (encoding, { expect }) => {
			const { readable, writable } = createStreamingCompression(encoding);
			const writer = writable.getWriter();
			const client = decodeAsClient(encoding, readable);
			// The write settles once the transform has handed on the chunk
			const written = writer.write(new TextEncoder().encode("<p>first</p>"));

			expect(await client.received("<p>first</p>")).toBe("<p>first</p>");
			await written;
			await writer.abort();
			await client.stop();
		}
	);

	test.for(["gzip", "br"] as const)(
		"%s delivers a chunk written soon after another without waiting for the body to end",
		async (encoding, { expect }) => {
			vi.useFakeTimers({
				toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
			});
			const flush = spyOnFlush(encoding);
			const { readable, writable } = createStreamingCompression(encoding);
			const writer = writable.getWriter();
			const client = decodeAsClient(encoding, readable);
			await writer.write(new TextEncoder().encode("<p>first</p>"));
			await client.received("<p>first</p>");

			// Written straight after the first, so it waits to share a flush
			await writer.write(new TextEncoder().encode("<p>second</p>"));
			expect(flush).toHaveBeenCalledTimes(1);

			// It still arrives once that wait is over, with the body still open
			await vi.runOnlyPendingTimersAsync();
			expect(await client.received("<p>second</p>")).toBe(
				"<p>first</p><p>second</p>"
			);
			expect(flush).toHaveBeenCalledTimes(2);
			await writer.abort();
			await client.stop();
		}
	);
});
