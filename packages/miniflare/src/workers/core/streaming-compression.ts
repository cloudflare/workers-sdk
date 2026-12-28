import zlib from "node:zlib";

/**
 * How long a chunk may wait in the encoder for more chunks to share its flush.
 * The first chunk, and any after a quiet spell, are flushed at once.
 */
const FLUSH_INTERVAL_MS = 10;

/**
 * How many bytes may be written between flushes, however quickly they arrive
 */
const MAX_UNFLUSHED_BYTES = 1024 * 1024;

/**
 * Compresses a body like Cloudflare does in production: as it streams, so each
 * chunk the Worker writes reaches the client without waiting for more.
 *
 * workerd's own encoder, used when a response carries `Content-Encoding: gzip`
 * or `br`, only flushes for `text/event-stream`. Any other streamed response
 * it compresses is held back until the encoder's buffer fills or the body
 * ends: https://github.com/cloudflare/workers-sdk/issues/6577
 *
 * This encoder flushes the first chunk at once. Chunks written within
 * `FLUSH_INTERVAL_MS` of that flush are flushed together when the window
 * ends, or sooner each time `MAX_UNFLUSHED_BYTES` have been written since the
 * last flush.
 * Flushing after every chunk made large bodies many times slower to compress:
 * https://github.com/cloudflare/workers-sdk/issues/17889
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
	// Brotli flushes with `BROTLI_OPERATION_FLUSH`. Gzip's default,
	// `Z_FULL_FLUSH`, would also reset its dictionary, so use `Z_SYNC_FLUSH`.
	const flushKind =
		encoding === "gzip"
			? zlib.constants.Z_SYNC_FLUSH
			: zlib.constants.BROTLI_OPERATION_FLUSH;
	let controller!: TransformStreamDefaultController<Uint8Array>;
	let failure: unknown;
	let unflushedBytes = 0;
	// Set from a flush until `FLUSH_INTERVAL_MS` later. Chunks written while
	// it's set wait for it, so they share one flush.
	let flushTimer: ReturnType<typeof setTimeout> | undefined;
	compressor.on("data", (chunk: Buffer) => {
		controller.enqueue(
			new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
		);
	});
	compressor.on("error", fail);

	// Errors the stream at once, rather than once the next chunk or the end of
	// the body arrives, which may not be for a while
	function fail(error: unknown) {
		if (failure !== undefined) {
			return;
		}
		failure = error;
		stopFlushTimer();
		try {
			controller.error(error);
		} catch {
			// The stream has already ended
		}
	}

	function flush(): Promise<void> {
		unflushedBytes = 0;
		flushTimer ??= setTimeout(onFlushTimer, FLUSH_INTERVAL_MS);
		return new Promise<void>((resolve, reject) => {
			compressor.flush(flushKind, (error?: Error | null) => {
				const flushError = error ?? failure;
				if (flushError !== undefined) {
					reject(flushError);
				} else {
					resolve();
				}
			});
		});
	}

	function onFlushTimer() {
		flushTimer = undefined;
		if (unflushedBytes > 0) {
			flush().catch(fail);
		}
	}

	function stopFlushTimer() {
		clearTimeout(flushTimer);
		flushTimer = undefined;
	}

	// Resolves once the compressor can take more input, or has been closed
	function drained(): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const settle = (error: unknown) => {
				compressor.off("drain", onDrain);
				compressor.off("error", settle);
				compressor.off("close", onClose);
				if (error === undefined) {
					resolve();
				} else {
					reject(error);
				}
			};
			const onDrain = () => settle(undefined);
			const onClose = () => settle(failure);
			compressor.once("drain", onDrain);
			compressor.once("error", settle);
			compressor.once("close", onClose);
		});
	}

	return new TransformStream<Uint8Array, Uint8Array>({
		start(c) {
			controller = c;
		},
		async transform(chunk) {
			if (failure !== undefined) {
				throw failure;
			}
			const ready = compressor.write(chunk);
			unflushedBytes += chunk.byteLength;
			if (flushTimer === undefined || unflushedBytes >= MAX_UNFLUSHED_BYTES) {
				await flush();
			} else if (!ready) {
				await drained();
			}
		},
		flush() {
			stopFlushTimer();
			if (failure !== undefined) {
				return Promise.reject(failure);
			}
			return new Promise<void>((resolve, reject) => {
				compressor.once("end", () => (failure ? reject(failure) : resolve()));
				compressor.once("error", reject);
				// Only settles if the compressor closes without ending or failing
				compressor.once("close", () =>
					reject(
						failure ?? new Error("Compressor closed before the body ended")
					)
				);
				compressor.end();
				// `end` is only emitted once the readable side has been consumed
				compressor.resume();
			});
		},
		cancel() {
			stopFlushTimer();
			compressor.destroy();
		},
	});
}
