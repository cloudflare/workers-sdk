import zlib from "node:zlib";

/**
 * Compresses a body like Cloudflare does in production: as it streams, so each
 * chunk the Worker writes reaches the client without waiting for more.
 *
 * workerd's own encoder, used when a response carries `Content-Encoding: gzip`
 * or `br`, only flushes for `text/event-stream`. Any other streamed response
 * it compresses is held back until the encoder's buffer fills or the body
 * ends: https://github.com/cloudflare/workers-sdk/issues/6577
 *
 * This encoder flushes after every chunk. That costs a little compression,
 * which doesn't matter in local development.
 *
 * @param encoding The content coding to compress with
 * @returns A stream that compresses what is written to it
 */
export function createStreamingCompression(
	encoding: "gzip" | "br"
): TransformStream<Uint8Array, Uint8Array> {
	const compressor =
		encoding === "gzip"
			? zlib.createGzip()
			: zlib.createBrotliCompress({
					params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
				});
	let controller!: TransformStreamDefaultController<Uint8Array>;
	let failure: unknown;
	compressor.on("data", (chunk: Buffer) => {
		controller.enqueue(
			new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
		);
	});
	compressor.on("error", (error) => {
		failure = error;
	});
	return new TransformStream<Uint8Array, Uint8Array>({
		start(c) {
			controller = c;
		},
		transform(chunk) {
			return new Promise<void>((resolve, reject) => {
				compressor.write(chunk);
				// Brotli flushes with `BROTLI_OPERATION_FLUSH`, gzip with `Z_SYNC_FLUSH`
				compressor.flush((error?: Error | null) => {
					const flushError = error ?? failure;
					if (flushError !== undefined) {
						reject(flushError);
					} else {
						resolve();
					}
				});
			});
		},
		flush() {
			return new Promise<void>((resolve, reject) => {
				compressor.once("end", () => (failure ? reject(failure) : resolve()));
				compressor.once("error", reject);
				compressor.end();
				// `end` is only emitted once the readable side has been consumed
				compressor.resume();
			});
		},
		cancel() {
			compressor.destroy();
		},
	});
}
