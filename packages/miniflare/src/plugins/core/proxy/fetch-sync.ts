import assert from "node:assert";
import { ReadableStream } from "node:stream/web";
import {
	MessageChannel,
	receiveMessageOnPort,
	type MessagePort,
	Worker,
} from "node:worker_threads";
import { Headers } from "../../../http";
import { MiniflareCoreError } from "../../../shared/error";
import { CoreHeaders } from "../../../workers";
import { JsonErrorSchema, reviveError } from "../errors";

export const DECODER = new TextDecoder();

export interface SynchronousRequestInit {
	method?: string;
	headers?: Record<string, string>;
	// `body` cannot be a `ReadableStream`, as we're blocking the main thread, so
	// chunks could never be read until after the response was received, leading
	// to deadlock
	body?: ArrayBuffer | NodeJS.ArrayBufferView | string | null;
}
export interface SynchronousResponse<H = Headers> {
	status: number;
	headers: H;
	// `ReadableStream` returned if `CoreHeaders.OP_RESULT_TYPE` header is
	// `ReadableStream`. In that case, we'll return the `ReadableStream` directly.
	body: ReadableStream | ArrayBuffer | null;
}

type WorkerResponse = { id: number } & (
	| { response: SynchronousResponse<Record<string, string>> }
	| { error: unknown }
);

const WORKER_SCRIPT = /* javascript */ `
const { createRequire } = require("module");
const { parentPort, workerData } = require("worker_threads");

// Requests use their own port so we can call receiveMessageOnPort() in host
const { notifyHandle, port, filename } = workerData;

// When running Miniflare from Jest, regular 'require("undici")' will fail here
// with "Error: Cannot find module 'undici'". Instead we need to create a
// 'require' using the '__filename' of the host... :(
const actualRequire = createRequire(filename);
const { Pool, fetch } = actualRequire("undici");

// Lets SynchronousFetcher#warm() know requests can now be served
parentPort.postMessage("ready");

let dispatcherUrl;
let dispatcher;

port.addEventListener("message", async (event) => {
  const { id, method, url, headers, body } = event.data;
  try {
    if (dispatcherUrl !== url) {
      dispatcherUrl = url;
      dispatcher = new Pool(new URL(url).origin, {
        allowH2: false,
        connect: { rejectUnauthorized: false },
              // Disable timeouts for local dev — long-running responses (streaming,
      // slow uploads, long-polling) should not be killed by undici defaults.
      headersTimeout: 0,
      bodyTimeout: 0,
      });
    }
    headers["${CoreHeaders.OP_SYNC}"] = "true";
    // body cannot be a ReadableStream, so no need to specify duplex
    const response = await fetch(url, { method, headers, body, dispatcher });
    const resultType = response.headers.get("${CoreHeaders.OP_RESULT_TYPE}");
    const responseBody = resultType === "ReadableStream"
      ? response.body
      : await response.arrayBuffer();
    if (resultType === "ReadableStream") {
      // The stream is transferred to the main thread and may outlive this
      // request. Retire its pool so a later synchronous fetch doesn't reuse
      // the stream's connection after the consumer finishes reading it.
      const responseDispatcher = dispatcher;
      dispatcher = undefined;
      dispatcherUrl = undefined;
      void responseDispatcher.close().catch(() => {});
    }
    const transferList = responseBody === null ? undefined : [responseBody];
    port.postMessage(
      {
        id,
        response: {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: responseBody,
        }
      },
      transferList
    );
  } catch (error) {
    try {
      port.postMessage({ id, error });
    } catch {
      // If error failed to serialise, post simplified version
      port.postMessage({ id, error: new Error(String(error)) });
    }
  } finally {
    // Publish THIS request's generation (never 0), not a bare flag: see fetch()
    Atomics.store(notifyHandle, /* index */ 0, /* generation */ (id + 1) | 0);
    Atomics.notify(notifyHandle, /* index */ 0);
  }
});

port.start();
`;

/**
 * Blocks until the worker publishes the requested reply generation, then
 * receives and returns that reply.
 *
 * @param notifyHandle Shared generation published by the worker.
 * @param port Port containing worker replies.
 * @param id Request identifier whose reply should be received.
 * @returns The matching worker reply.
 */
export function receiveReply(
	notifyHandle: Int32Array,
	port: MessagePort,
	id: number
): WorkerResponse {
	// Each request owns a generation (`id + 1`, never 0) that the worker stores
	// once its reply is in the port's queue. A shared 0/1 flag raced: a reply's
	// `store(1)` could land before our `Atomics.wait` (which then returned
	// "not-equal" at once) while its `Atomics.notify` landed after the NEXT
	// request had armed its wait. That wait woke to an empty queue, the
	// `assert` below threw, and every later call received the previous
	// call's reply (a preempted worker thread under a contended CI runner).
	const generation = (id + 1) | 0;
	// Block until the worker has published THIS request's generation. A stale
	// notify from the previous reply wakes us early, so re-check and wait
	// again; the store follows the reply's `postMessage`, so once the
	// generation is seen the reply is already in the port's queue.
	for (
		let seen = Atomics.load(notifyHandle, /* index */ 0);
		seen !== generation;
		seen = Atomics.load(notifyHandle, /* index */ 0)
	) {
		Atomics.wait(notifyHandle, /* index */ 0, seen);
	}
	// Never yielded to the event loop here, and the caller is the only one with
	// access to this port, so know this message is for this request
	const message: WorkerResponse | undefined =
		receiveMessageOnPort(port)?.message;
	assert(message?.id === id);
	return message;
}

// Ideally we would just have a single, shared `unref()`ed `Worker`, and an
// exported `fetchSync()` method. However, if a `ReadableStream` is transferred
// from the worker, and not consumed, it will prevent the process from exiting.
// Since we'll pass some of these `ReadableStream`s directly to users (e.g.
// `R2ObjectBody#body`), we can't guarantee they'll all be consumed. Therefore,
// we create a new `SynchronousFetcher` instance per `Miniflare` instance, and
// clean it up on `Miniflare#dispose()`, allowing the process to exit cleanly.
export class SynchronousFetcher {
	readonly #channel: MessageChannel;
	readonly #notifyHandle: Int32Array;
	#worker?: Worker;
	#ready?: Promise<void>;
	#nextId = 0;
	#disposed = false;

	constructor() {
		this.#channel = new MessageChannel();
		this.#notifyHandle = new Int32Array(new SharedArrayBuffer(4));
	}

	/**
	 * Starts the worker and resolves once it can serve requests, so the first
	 * `fetch()` doesn't block the main thread while the worker boots.
	 */
	warm(): Promise<void> {
		this.#ensureWorker();
		assert(this.#ready !== undefined);
		return this.#ready;
	}

	#ensureWorker() {
		if (this.#worker !== undefined) {
			return;
		}
		const worker = new Worker(WORKER_SCRIPT, {
			eval: true,
			workerData: {
				notifyHandle: this.#notifyHandle,
				port: this.#channel.port2,
				filename: __filename,
			},
			transferList: [this.#channel.port2],
		});
		this.#worker = worker;
		// Also settles if the worker exits first (e.g. dispose() during startup).
		// No "error" listener, so a startup failure still surfaces as before.
		this.#ready = new Promise((resolve) => {
			const settle = () => {
				worker.off("message", settle);
				worker.off("exit", settle);
				resolve();
			};
			worker.on("message", settle);
			worker.on("exit", settle);
		});
	}

	fetch(url: URL | string, init: SynchronousRequestInit): SynchronousResponse {
		// Once disposed, the worker has been terminated (or is terminating), so
		// nothing would ever publish a reply and `receiveReply()` would block the
		// main thread forever. Proxies created from a reply read during
		// `dispose()` aren't poisoned, so they can still reach here.
		if (this.#disposed) {
			throw new MiniflareCoreError(
				"ERR_DISPOSED",
				"Cannot use disposed instance"
			);
		}
		this.#ensureWorker();
		const id = this.#nextId++;
		this.#channel.port1.postMessage({
			id,
			method: init.method,
			url: url.toString(),
			headers: init.headers,
			body: init.body,
		});
		const message = receiveReply(this.#notifyHandle, this.#channel.port1, id);
		if ("response" in message) {
			const { status, headers: rawHeaders, body } = message.response;
			const headers = new Headers(rawHeaders);
			const stack = headers.get(CoreHeaders.ERROR_STACK);
			if (status === 500 && stack !== null && body !== null) {
				// `CoreHeaders.ERROR_STACK` header should never be set with
				// `CoreHeaders.OP_RESULT_TYPE: ReadableStream`
				assert(!(body instanceof ReadableStream));
				const caught = JsonErrorSchema.parse(JSON.parse(DECODER.decode(body)));
				// No need to specify `workerSrcOpts` here assuming we only
				// synchronously fetch from internal Miniflare code (e.g. proxy server)
				throw reviveError([], caught);
			}
			// TODO(soon): add support for MINIFLARE_ASSERT_BODIES_CONSUMED here
			return { status, headers, body };
		} else {
			throw message.error;
		}
	}

	async dispose() {
		this.#disposed = true;
		await this.#worker?.terminate();
	}
}
