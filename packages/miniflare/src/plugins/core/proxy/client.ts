/* eslint-disable @typescript-eslint/no-unsafe-function-type -- Proxy client uses Function type for dynamic RPC method proxying */
import assert from "node:assert";
import crypto from "node:crypto";
import { ReadableStream, TransformStream } from "node:stream/web";
import util from "node:util";
import { newWebSocketRpcSession, RpcPromise, RpcStub } from "capnweb";
import { stringify } from "devalue";
import { Agent, WebSocket } from "undici";
import { Request } from "../../../http";
import { prefixStream, readPrefix } from "../../../shared";
import {
	CoreHeaders,
	CorePaths,
	createHTTPReducers,
	createHTTPRevivers,
	isDurableObjectStub,
	isHeadersLike,
	isR2ObjectWriteHttpMetadata,
	isRequestLike,
	isResponseLike,
	parseWithReadableStreams,
	PROXY_ERROR_NAME_KEY,
	ProxyAddresses,
	ProxyOps,
	stringifyWithStreams,
	structuredSerializableReducers,
	structuredSerializableRevivers,
} from "../../../workers";
import { DECODER, SynchronousFetcher } from "./fetch-sync";
import { NODE_PLATFORM_IMPL } from "./types";
import type { DispatchFetch, RequestInit, Response } from "../../../http";
import type {
	Awaitable,
	ProxyRpcApi,
	ReducersRevivers,
	StringifiedWithStream,
} from "../../../workers";
import type { SynchronousResponse } from "./fetch-sync";
import type {
	ImageDrawOptions,
	ImageOutputOptions,
	ImagesBinding,
	ImageTransform,
	ImageTransformationResult,
	ImageTransformer,
	ServiceWorkerGlobalScope,
} from "@cloudflare/workers-types/experimental";

const kAddress = Symbol("kAddress");
const kName = Symbol("kName");
// Returns the Cap'n Web stub behind a Workers RPC proxy
const kRaw = Symbol("kRaw");
// Registered globally, unlike the symbols above, as streams may be passed
// between proxies created by different loaded copies of Miniflare (e.g. the
// Vitest plugin and Wrangler resolving separate installs), which would
// otherwise each have their own distinct symbol and never see the length.
const kStreamLength: unique symbol = Symbol.for("miniflare.kStreamLength");
interface LengthTrackedStream extends ReadableStream {
	[kStreamLength]?: number;
}
interface NativeTarget {
	// `kAddress` is used as a brand for `NativeTarget`. Pointer to the "heap"
	// map in the `ProxyServer` Durable Object.
	[kAddress]: number;
	// Use `Symbol` for name too, so we can use it as a unique property key in
	// `ProxyClientHandler`. Usually the `.constructor.name` of the object.
	[kName]: string;
}

function isNativeTarget(value: unknown): value is NativeTarget {
	return typeof value === "object" && value !== null && kAddress in value;
}

// Service bindings and Durable Object stubs, which `workerd` doesn't make
// callable or disposable, unlike other Workers RPC stubs
function isServiceTarget(target: NativeTarget | undefined): boolean {
	const name = target?.[kName];
	return (
		name === "Fetcher" || (name !== undefined && isDurableObjectStub(name))
	);
}

/** Sockets, WebSocket upgrades and synchronous stub properties need the native proxy. */
function isNativeServiceMember(target: NativeTarget, key: string): boolean {
	if (key === "id" || key === "name") {
		return isDurableObjectStub(target[kName]);
	}
	return (key === "fetch" || key === "connect") && isServiceTarget(target);
}

// Workers RPC proxies that aren't functions (e.g. for service bindings)
function isRpcProxyObject(value: unknown): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [kRaw]?: unknown })[kRaw] !== undefined
	);
}

// Special targets for objects automatically added to the `ProxyServer` "heap"
const TARGET_GLOBAL: NativeTarget = {
	[kAddress]: ProxyAddresses.GLOBAL,
	[kName]: "global",
};
const TARGET_ENV: NativeTarget = {
	[kAddress]: ProxyAddresses.ENV,
	[kName]: "env",
};

const reducers: ReducersRevivers = {
	...structuredSerializableReducers,
	...createHTTPReducers(NODE_PLATFORM_IMPL),
	Native(value) {
		if (isNativeTarget(value)) {
			return [value[kAddress], value[kName]];
		}
	},
};
const revivers: ReducersRevivers = {
	...structuredSerializableRevivers,
	...createHTTPRevivers(NODE_PLATFORM_IMPL),
	// `Native` reviver depends on `ProxyStubHandler` methods
};

export const PROXY_SECRET = crypto.randomBytes(16);
const PROXY_SECRET_HEX = PROXY_SECRET.toString("hex");

function isClientError(status: number) {
	return 400 <= status && status < 500;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

// `workerd` closes WebSockets receiving messages over 32 MiB, ending the
// session and breaking every stub, so calls with more data than this are
// rejected before they're sent
const MAX_INLINE_SIZE = 31 * 1024 * 1024; // 31 MiB, leaving room for the rest
// Cap'n Web sends each chunk of a stream argument in its own message, so larger
// chunks are split
const MAX_STREAM_CHUNK_SIZE = 1024 * 1024; // 1 MiB

/**
 * @returns Stream splitting chunks larger than `MAX_STREAM_CHUNK_SIZE`
 */
function createChunkSplitter(): TransformStream {
	return new TransformStream({
		transform(chunk, controller) {
			if (
				!ArrayBuffer.isView(chunk) ||
				chunk.byteLength <= MAX_STREAM_CHUNK_SIZE
			) {
				controller.enqueue(chunk);
				return;
			}
			const bytes = new Uint8Array(
				chunk.buffer,
				chunk.byteOffset,
				chunk.byteLength
			);
			for (let i = 0; i < bytes.byteLength; i += MAX_STREAM_CHUNK_SIZE) {
				controller.enqueue(bytes.subarray(i, i + MAX_STREAM_CHUNK_SIZE));
			}
		},
	});
}

function poisonedError() {
	return new Error(
		"Attempted to use poisoned stub. Stubs to runtime objects must be " +
			"re-created after calling `Miniflare#setOptions()` or `Miniflare#dispose()`."
	);
}

/**
 * Restores error names Cap'n Web can't revive itself (see
 * `PROXY_ERROR_NAME_KEY`).
 *
 * @param error Value thrown by, or returned over, Cap'n Web
 */
function restoreErrorName(error: unknown) {
	if (!(error instanceof Error)) {
		return;
	}
	if (PROXY_ERROR_NAME_KEY in error) {
		const record = error as unknown as Record<string, unknown>;
		const name = record[PROXY_ERROR_NAME_KEY];
		delete record[PROXY_ERROR_NAME_KEY];
		if (typeof name === "string") {
			error.name = name;
		}
	}
	restoreErrorName(error.cause);
}

/**
 * Converts `Headers`, `Request`s and `Response`s to Node's globals, the only
 * ones Cap'n Web can serialise (e.g. from Miniflare's `undici` classes).
 * Bodies are replaced, as Node.js may read them in chunks too large to send.
 * `Request`s keep the fields `workerd` keeps over Workers RPC. Others (e.g.
 * `keepalive`, `mode`) are dropped, as Node.js rejects some with stream bodies.
 *
 * @param value Argument about to be sent over Cap'n Web
 * @param state Tracks inline metadata and the streams sent separately
 * @param encodeBody Encodes a body like a stream argument
 * @returns Equivalent global instance, or `undefined` if `value` isn't one of
 * these types
 */
function toGlobalHTTPObject(
	value: object,
	state: EncodeState,
	encodeBody: (body: object) => unknown
): object | undefined {
	if (isHeadersLike(value)) {
		const headers = [...value.entries()];
		state.inlineSize += Buffer.byteLength(JSON.stringify(headers));
		return Object.getPrototypeOf(value) === globalThis.Headers.prototype
			? value
			: new globalThis.Headers(headers);
	}
	let result: globalThis.Request | globalThis.Response;
	if (isRequestLike(value)) {
		// Throw like `workerd` does for these, as Cap'n Web would end the session
		// failing to rebuild the request there
		const { cache, redirect } = value as { cache?: string; redirect: string };
		const supported = [undefined, "default", "no-store", "no-cache"];
		if (!supported.includes(cache)) {
			throw new TypeError(`Unsupported cache mode: ${cache}`);
		}
		if (redirect !== "follow" && redirect !== "manual") {
			throw new TypeError(
				`Invalid redirect value, must be one of "follow" or "manual"`
			);
		}
		state.inlineSize += Buffer.byteLength(
			JSON.stringify([value.method, value.url])
		);
		result = new globalThis.Request(value.url, {
			method: value.method,
			headers: [...value.headers.entries()],
			body: (value.body && encodeBody(value.body)) as globalThis.ReadableStream,
			redirect,
			cache: cache === "default" ? undefined : cache,
			duplex: value.body === null ? undefined : "half",
		} as globalThis.RequestInit);
	} else if (isResponseLike(value)) {
		state.inlineSize += Buffer.byteLength(JSON.stringify(value.statusText));
		result = new globalThis.Response(
			(value.body && encodeBody(value.body)) as globalThis.ReadableStream,
			{
				status: value.status,
				statusText: value.statusText,
				headers: [...value.headers.entries()],
			}
		);
	} else {
		return;
	}
	state.inlineSize += Buffer.byteLength(
		JSON.stringify([...result.headers.entries()])
	);
	// Cap'n Web serialises `cf` if present
	if ("cf" in value && value.cf !== undefined) {
		state.inlineSize += Buffer.byteLength(JSON.stringify(value.cf) ?? "");
		Object.defineProperty(result, "cf", { value: value.cf });
	}
	return result;
}

// Cap'n Web session with `ProxyServer`, used for objects that speak Workers RPC
class ProxyRpcSession {
	readonly api: RpcStub<ProxyRpcApi>;
	// Use `undici`'s `WebSocket` with our own dispatcher, rather than `ws` or
	// the global `WebSocket`, so request mocking libraries (e.g. MSW) don't
	// intercept the connection
	readonly #dispatcher: Agent;
	readonly #webSocket: WebSocket;
	#closed = false;

	constructor(url: URL) {
		const webSocketUrl = new URL(url);
		webSocketUrl.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		this.#dispatcher = new Agent({
			connect: { rejectUnauthorized: false },
			// We trust `ProxyServer`, so allow results as large as Node can handle
			webSocket: { maxPayloadSize: 0 },
		});
		this.#webSocket = new WebSocket(webSocketUrl, {
			headers: {
				[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
				[CoreHeaders.OP]: ProxyOps.CONNECT,
			},
			dispatcher: this.#dispatcher,
		});
		this.api = newWebSocketRpcSession<ProxyRpcApi>(
			this.#webSocket as unknown as globalThis.WebSocket,
			undefined,
			{ limits: { maxMessageSize: Infinity } }
		);
		// Cap'n Web queues calls until the WebSocket opens, and listens for
		// "error"s to reject them
		this.#webSocket.addEventListener("close", () => (this.#closed = true), {
			once: true,
		});
	}

	get closed(): boolean {
		return this.#closed;
	}

	dispose(): void {
		this.#closed = true;
		this.api[Symbol.dispose]();
		void this.#dispatcher.destroy().catch(() => {});
	}
}

// Exported public API of the proxy system
export class ProxyClient {
	#bridge: ProxyClientBridge;

	constructor(runtimeEntryURL: URL, dispatchFetch: DispatchFetch) {
		this.#bridge = new ProxyClientBridge(
			new URL(CorePaths.PLATFORM_PROXY, runtimeEntryURL),
			dispatchFetch
		);
	}

	// Lazily initialise proxies as required
	#globalProxy?: ServiceWorkerGlobalScope;
	#envProxy?: Record<string, unknown>;
	get global(): ServiceWorkerGlobalScope {
		return (this.#globalProxy ??= this.#bridge.getProxy(TARGET_GLOBAL));
	}
	get env(): Record<string, unknown> {
		return (this.#envProxy ??= this.#bridge.getProxy(TARGET_ENV));
	}

	poisonProxies(): void {
		this.#bridge.poisonProxies();
		// Reset `#{global,env}Proxy` so they aren't poisoned on next access
		this.#globalProxy = undefined;
		this.#envProxy = undefined;
	}

	/**
	 * Resolves once synchronous proxy calls can be served without blocking the
	 * main thread on worker startup.
	 */
	warm(): Promise<void> {
		return this.#bridge.sync.warm();
	}

	setRuntimeEntryURL(runtimeEntryURL: URL) {
		// This function will be called whenever the runtime restarts. The URL may
		// be different if the port has changed.
		this.#bridge.url = new URL(CorePaths.PLATFORM_PROXY, runtimeEntryURL);
	}

	dispose(): Promise<void> {
		// Intentionally not resetting `#{global,env}Proxy` to keep them poisoned.
		// `workerd` won't be started again by this `Miniflare` instance after
		// `dispose()` is called.
		return this.#bridge.dispose();
	}
}

interface EncodeState {
	// Estimated serialised size of everything sent in the call's message
	inlineSize: number;
	// Stream arguments, and the splitters sent in their place
	streams: Map<ReadableStream, TransformStream>;
	// Arrays and objects containing the value being encoded
	ancestors: Set<object>;
}

type DynamicRpcStub = (RpcStub<unknown> | RpcPromise<unknown>) &
	Record<string, RpcPromise<unknown>> &
	((...args: unknown[]) => RpcPromise<unknown>);

// Cap'n Web stub behind a Workers RPC proxy, shared with the proxy's finalizer
interface RpcStubRef {
	raw: RpcStub<unknown> | RpcPromise<unknown>;
	// Session `raw` was created on, if it's for a "heap" object. The "heap"
	// outlives sessions, so these get a new stub if it closes.
	session?: ProxyRpcSession;
	// Set once a call result is awaited, as Cap'n Web then releases it itself
	awaited?: boolean;
}

interface RpcProxyOptions {
	// Native target, if this is a proxy for a "heap" object
	target?: NativeTarget;
	// Whether this is thenable, i.e. for a property or call result
	isPromise?: boolean;
	// Proxy `raw` was derived from, which must outlive it, as it releases the
	// stub `raw` depends on when garbage collected
	parent?: object;
	// Whether to release `raw` once the proxy is garbage collected
	owned?: boolean;
}

interface NativeTargetHeldValue {
	// "Heap" address, if this is a proxy for a "heap" object
	address?: number;
	version: number;
	// Cap'n Web stub to release
	ref?: RpcStubRef;
}

// Class containing functions that should accessible by both `ProxyClient` and
// the proxy handlers, but not exported to consumers of `ProxyClient`
class ProxyClientBridge {
	// Each proxy stub is initialised with the version stored here. Whenever
	// `poisonProxies()` is called, this version is incremented. Before the
	// proxy makes any request to `workerd`, it checks the version number here
	// matches its own internal version, and throws if not.
	#version = 0;
	// Whenever the `ProxyServer` returns a native target, it adds a strong
	// reference to the "heap" in the singleton object. This prevents the object
	// being garbage collected. To solve this, we register the native target
	// proxies on the client in a `FinalizationRegistry`. When the proxies get
	// garbage collected, we let the `ProxyServer` know it can release the strong
	// "heap" reference, as we'll never be able to access it again. Importantly,
	// we need to unregister all proxies from the registry when we poison them,
	// as the references will be invalid, and a new object with the same address
	// may be added to the "heap".
	readonly #finalizationRegistry: FinalizationRegistry<NativeTargetHeldValue>;
	// Garbage collection passes will free lots of objects at once. Rather than
	// sending a `DELETE` request for each address, we batch finalisations within
	// 100ms of each other into one request. This ensures we don't create *lots*
	// of TCP connections to `workerd` in `dispatchFetch()` for all the concurrent
	// requests.
	readonly #finalizeBatch: NativeTargetHeldValue[] = [];
	#finalizeBatchTimeout?: ReturnType<typeof setTimeout>;

	readonly sync = new SynchronousFetcher();
	// Cap'n Web session, used for objects that speak Workers RPC
	#session?: ProxyRpcSession;

	constructor(
		public url: URL,
		readonly dispatchFetch: DispatchFetch
	) {
		this.#finalizationRegistry = new FinalizationRegistry(this.#finalizeProxy);
	}

	get version(): number {
		return this.#version;
	}

	/**
	 * @returns Open Cap'n Web session, replacing the previous one if it closed
	 * (e.g. `workerd` closes it on receiving a message that's too large)
	 */
	get session(): ProxyRpcSession {
		if (this.#session === undefined || this.#session.closed) {
			this.#session?.dispose();
			this.#session = new ProxyRpcSession(this.url);
		}
		return this.#session;
	}

	/**
	 * Records the `Content-Length` of a stream returned by the `ProxyServer`,
	 * so it can be restored if the same stream is passed back in.
	 *
	 * @param stream Stream returned to the caller of a proxied method
	 * @param headers Headers of the response `stream` was read from
	 */
	trackStreamLength(
		stream: ReadableStream,
		headers: { get(name: string): string | null }
	): void {
		const contentLength = headers.get("Content-Length");
		if (contentLength === null) {
			return;
		}
		const length = parseInt(contentLength);
		if (!Number.isNaN(length)) {
			(stream as LengthTrackedStream)[kStreamLength] = length;
		}
	}

	/**
	 * @param stream Stream about to be sent as a proxied call argument
	 * @returns The length recorded by `trackStreamLength()` for this exact
	 * stream object, or `undefined` if it wasn't returned by the `ProxyServer`
	 * or had no known length
	 */
	getStreamLength(stream: ReadableStream): number | undefined {
		return (stream as LengthTrackedStream)[kStreamLength];
	}

	#finalizeProxy = (held: NativeTargetHeldValue) => {
		// Called when the `Proxy` with address `targetAddress` gets garbage
		// collected. This removes the target from the `ProxyServer` "heap".
		this.#finalizeBatch.push(held);
		clearTimeout(this.#finalizeBatchTimeout);
		this.#finalizeBatchTimeout = setTimeout(this.#finalizeProxyBatch, 100);
	};

	#finalizeProxyBatch = async () => {
		const addresses: number[] = [];
		for (const held of this.#finalizeBatch.splice(0)) {
			// Sanity check: make sure the proxy hasn't been poisoned. We should
			// unregister all proxies from the finalisation registry when poisoning,
			// but it doesn't hurt to be careful.
			if (held.version === this.#version) {
				if (held.address !== undefined) {
					addresses.push(held.address);
				}
				if (held.ref !== undefined && !held.ref.awaited) {
					held.ref.raw[Symbol.dispose]();
				}
			}
		}
		// If there are no addresses to free, we don't need to send a request
		if (addresses.length === 0) {
			return;
		}
		try {
			await this.dispatchFetch(this.url, {
				method: "DELETE",
				headers: {
					[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
					[CoreHeaders.OP]: ProxyOps.FREE,
					[CoreHeaders.OP_TARGET]: addresses.join(","),
				},
			});
		} catch {
			// Ignore network errors when freeing. If this `dispatchFetch()` throws,
			// it's likely the runtime has shutdown, so the entire "heap" has been
			// destroyed anyway. There's a small chance of a memory leak here if this
			// threw for another reason.
		}
	};

	getProxy<T extends object>(target: NativeTarget): T {
		const handler = new ProxyStubHandler(this, target);

		type WithCustomInspect<T> = T & {
			[util.inspect.custom]?: unknown;
		};
		const proxyTarget: WithCustomInspect<object> = {};
		proxyTarget[util.inspect.custom] = handler.inspect;
		const proxy = new Proxy<T>(proxyTarget as T, handler);

		this.#register(proxy, target[kAddress]);
		return proxy;
	}

	#register(proxy: object, address?: number, ref?: RpcStubRef) {
		const held: NativeTargetHeldValue = {
			address,
			version: this.#version,
			ref,
		};
		this.#finalizationRegistry.register(proxy, held, this);
	}

	/**
	 * Creates a proxy for a "heap" object that speaks Workers RPC (e.g. a
	 * service binding or Durable Object stub).
	 *
	 * @param target Native target for the "heap" object
	 */
	createHeapRpcProxy(target: NativeTarget): object {
		const session = this.session;
		// Cap'n Web pipelines calls on the returned `RpcPromise`, so we can use it
		// immediately, without waiting for a round trip
		const raw = session.api.stub(target[kAddress]);
		return this.createRpcProxy({ raw, session }, { target, owned: true });
	}

	/**
	 * Wraps a Cap'n Web stub or promise, so it can be used like a Workers RPC
	 * stub returned by the rest of the proxy.
	 *
	 * @param ref Cap'n Web `RpcStub` or `RpcPromise` to wrap
	 * @param options How the proxy behaves, and when `ref` is released
	 */
	createRpcProxy(ref: RpcStubRef, options: RpcProxyOptions = {}): object {
		const handler = new RpcProxyHandler(this, ref, options);
		// Cap'n Web stubs are callable, so this must be too, apart from services
		const callable = !isServiceTarget(options.target);
		// `util.inspect()` inspects the target directly, rather than the `Proxy`
		const proxyTarget = Object.assign(callable ? () => {} : {}, {
			[util.inspect.custom]: handler.inspect,
		});
		const proxy = new Proxy(proxyTarget, handler);
		handler.proxy = proxy;
		if (options.owned) {
			this.#register(proxy, options.target?.[kAddress], ref);
		}
		return proxy;
	}

	/**
	 * Prepares arguments for a Workers RPC call over Cap'n Web.
	 *
	 * @param args Arguments passed by the user
	 * @returns Arguments to send, and a function to start piping stream
	 * arguments once the call has been made
	 */
	encodeArgs(args: unknown[]): {
		encodedArgs: unknown[];
		pipeStreams(): void;
	} {
		const state: EncodeState = {
			inlineSize: 0,
			streams: new Map(),
			ancestors: new Set(),
		};
		const encodedArgs = args.map((arg) => this.#encode(arg, state));
		if (state.inlineSize > MAX_INLINE_SIZE) {
			throw new RangeError(
				"Workers RPC arguments exceed Miniflare's estimated 31 MiB limit. Send large values as a ReadableStream instead."
			);
		}
		return {
			encodedArgs,
			pipeStreams() {
				for (const [stream, splitter] of state.streams) {
					// Errors are passed on to the splitter
					void stream.pipeTo(splitter.writable).catch(() => {});
				}
			},
		};
	}

	#encode(value: unknown, state: EncodeState): unknown {
		// Estimate the size of `value` in Cap'n Web's JSON messages, including a
		// separator
		state.inlineSize += 1;
		if (typeof value === "string" || value instanceof URL) {
			state.inlineSize += Buffer.byteLength(JSON.stringify(value));
			return value;
		}
		if (value === undefined) {
			state.inlineSize += '["undefined"]'.length;
			return value;
		}
		if (
			(typeof value !== "object" || value === null) &&
			typeof value !== "function"
		) {
			state.inlineSize += String(value).length;
			return value;
		}
		// Workers RPC proxies throw here once poisoned
		const raw = (value as { [kRaw]?: unknown })[kRaw];
		if (raw !== undefined) {
			return raw;
		}
		if (isNativeTarget(value)) {
			// Like `workerd`, which can't send native objects over Workers RPC
			throw new DOMException(
				`Could not serialize object of type "${value[kName]}".`,
				"DataCloneError"
			);
		}
		if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
			// Cap'n Web base64 encodes bytes
			state.inlineSize += Math.ceil(value.byteLength / 3) * 4;
			return value;
		}
		if (value instanceof ReadableStream) {
			// Piping a locked stream would fail after the call is sent, leaving the
			// Worker reading a stream that never ends. Cap'n Web does the same
			// (https://github.com/cloudflare/capnweb/issues/295).
			if (value.locked) {
				throw new TypeError("Cannot send a locked ReadableStream");
			}
			if (state.streams.has(value)) {
				throw new TypeError(
					"Cannot send the same ReadableStream more than once in a single Workers RPC call"
				);
			}
			const splitter = createChunkSplitter();
			state.streams.set(value, splitter);
			return splitter.readable;
		}
		if (value instanceof Blob && !(value instanceof File)) {
			// `workerd` counts blobs towards the limit too
			state.inlineSize += value.size;
			// Cap'n Web only accepts exact `Blob`s, but Node.js sometimes returns
			// subclasses (e.g. from `Blob#slice()` in Node.js 22). It sends them as
			// streams, which Node.js reads in one chunk, so split those too.
			const blob = new Blob([value], { type: value.type });
			const stream = () =>
				(Blob.prototype.stream.call(blob) as ReadableStream).pipeThrough(
					createChunkSplitter()
				);
			return Object.defineProperty(blob, "stream", { value: stream });
		}
		const globalHTTPObject = toGlobalHTTPObject(value, state, (body) =>
			this.#encode(body, state)
		);
		if (globalHTTPObject !== undefined) {
			return globalHTTPObject;
		}
		if (!Array.isArray(value) && !isPlainObject(value)) {
			return value;
		}
		if (state.ancestors.has(value)) {
			throw new TypeError("Cannot send cyclic values over Workers RPC");
		}
		state.ancestors.add(value);
		let result: unknown;
		if (Array.isArray(value)) {
			// Cap'n Web wraps arrays in another array
			state.inlineSize += 4;
			result = Array.from(value, (item) => this.#encode(item, state));
		} else {
			state.inlineSize += 2;
			const record: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(value)) {
				state.inlineSize += Buffer.byteLength(JSON.stringify(k)) + 1;
				record[k] = this.#encode(v, state);
			}
			result = record;
		}
		state.ancestors.delete(value);
		return result;
	}

	/**
	 * Converts a Workers RPC result received over Cap'n Web into values returned
	 * to the user.
	 *
	 * @param value Result received over Cap'n Web
	 */
	decode(value: unknown): unknown {
		if (
			(typeof value !== "object" || value === null) &&
			typeof value !== "function"
		) {
			return value;
		}
		// Cap'n Web resolves promises in results before returning them
		if (value instanceof RpcStub) {
			return this.createRpcProxy({ raw: value }, { owned: true });
		}
		if (value instanceof Error) {
			restoreErrorName(value);
			return value;
		}
		let result: object;
		if (Array.isArray(value)) {
			result = value.map((v) => this.decode(v));
		} else if (isPlainObject(value)) {
			const record: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(value)) {
				record[k] = this.decode(v);
			}
			result = record;
		} else {
			return value;
		}
		// Cap'n Web gives results a disposer, releasing all stubs inside
		if (Object.hasOwn(value, Symbol.dispose)) {
			Object.defineProperty(result, Symbol.dispose, {
				value: (value as unknown as Disposable)[Symbol.dispose],
				writable: true,
				configurable: true,
			});
		}
		return result;
	}

	poisonProxies(): void {
		this.#version++;
		// This function will be called whenever `setOptions()` or `dispose()` is
		// called. We must also unregister all finalizers as the heap will be reset,
		// and we don't want a new object added with the same address to be freed
		// when it's still accessible.
		this.#finalizationRegistry.unregister(this);
		// Close the session, rejecting calls on stubs returned over it
		this.#session?.dispose();
		this.#session = undefined;
	}

	dispose(): Promise<void> {
		clearTimeout(this.#finalizeBatchTimeout);
		this.poisonProxies();
		return this.sync.dispose();
	}
}

// Proxy handler for objects that speak Workers RPC (e.g. service bindings,
// Durable Object stubs, `RpcTarget`s and functions). Everything is forwarded
// to an underlying Cap'n Web stub, so these never block the main thread.
class RpcProxyHandler implements ProxyHandler<object> {
	readonly #version: number;
	#settled?: Promise<unknown>;
	#nativeHandler?: ProxyStubHandler<object>;
	// Proxy using this handler, the parent of proxies derived from it
	proxy?: object;

	constructor(
		readonly bridge: ProxyClientBridge,
		readonly ref: RpcStubRef,
		readonly options: RpcProxyOptions
	) {
		this.#version = bridge.version;
	}

	get #poisoned() {
		return this.#version !== this.bridge.version;
	}
	#assertSafe() {
		if (this.#poisoned) {
			throw poisonedError();
		}
	}

	get #raw() {
		const { target } = this.options;
		if (target !== undefined && this.ref.session?.closed) {
			const session = this.bridge.session;
			this.ref.raw = session.api.stub(target[kAddress]);
			this.ref.session = session;
		}
		return this.ref.raw as DynamicRpcStub;
	}

	inspect = (_depth: number, options: util.InspectOptions) => {
		const details = {
			name: this.options.target?.[kName],
			poisoned: this.#poisoned,
		};
		const type = this.options.isPromise ? "RpcPromise" : "RpcStub";
		return `${type} ${util.inspect(details, options)}`;
	};

	#settle(): Promise<unknown> {
		if (this.#poisoned) {
			return Promise.reject(poisonedError());
		}
		this.ref.awaited = true;
		return (this.#settled ??= this.#resolve());
	}
	async #resolve(): Promise<unknown> {
		try {
			return this.bridge.decode(await this.#raw);
		} catch (e) {
			restoreErrorName(e);
			if (typeof e === "object" && e !== null) {
				Error.captureStackTrace(e, this.#resolve);
			}
			throw e;
		}
	}

	get(_target: object, key: string | symbol) {
		if (key === util.inspect.custom) {
			return this.inspect;
		}

		// Once poisoned, results reject rather than throw, like other promises
		if (this.options.isPromise) {
			if (key === "then") {
				return (
					onFulfilled?: (value: unknown) => unknown,
					onRejected?: (reason: unknown) => unknown
				) => this.#settle().then(onFulfilled, onRejected);
			}
			if (key === "catch") {
				return (onRejected?: (reason: unknown) => unknown) =>
					this.#settle().catch(onRejected);
			}
			if (key === "finally") {
				return (onFinally?: () => void) => this.#settle().finally(onFinally);
			}
		}
		this.#assertSafe();
		if (key === kRaw) {
			return this.#raw;
		}
		if (key === Symbol.dispose) {
			// Only stubs, and promises for call results, are disposable
			return isServiceTarget(this.options.target)
				? undefined
				: this.#raw[Symbol.dispose];
		}
		if (typeof key === "symbol" || key === "then" || key === "toJSON") {
			return undefined;
		}
		// Cap'n Web stubs return their own methods for these (e.g. `dup()`,
		// `map()`, `toString()`), so they can't be called remotely. Behave like
		// other objects for `Object.prototype`'s instead.
		if (key in RpcPromise.prototype) {
			return Reflect.get(Object.prototype, key);
		}

		const { target } = this.options;
		if (target !== undefined && isNativeServiceMember(target, key)) {
			const native = (this.#nativeHandler ??= new ProxyStubHandler(
				this.bridge,
				target
			));
			if (key === "fetch") {
				return (...args: unknown[]) => {
					this.#assertSafe();
					return native.fetcherFetchCall(args);
				};
			}
			return native.get({}, key, undefined);
		}
		return this.bridge.createRpcProxy(
			{ raw: this.#raw[key] },
			{ isPromise: true, parent: this.proxy }
		);
	}

	has(_target: object, key: string | symbol) {
		// Like Cap'n Web stubs, any property may exist remotely
		return (
			typeof key === "string" &&
			key !== "toJSON" &&
			(this.options.isPromise || key !== "then")
		);
	}

	apply(_target: object, _thisArg: unknown, args: unknown[]) {
		this.#assertSafe();
		const { encodedArgs, pipeStreams } = this.bridge.encodeArgs(args);
		const result = this.#raw(...encodedArgs);
		// Only lock stream arguments once Cap'n Web accepts the call, so rejected
		// calls can be retried with them
		pipeStreams();
		return this.bridge.createRpcProxy(
			{ raw: result },
			{ isPromise: true, parent: this.proxy, owned: true }
		);
	}
}

// Proxy handler for native "heap" objects (e.g. `KVNamespace`, `R2Object`)
class ProxyStubHandler<T extends object> implements ProxyHandler<T> {
	readonly #version: number;
	readonly #stringifiedTarget: string;
	readonly #knownValues = new Map<string, unknown>();
	readonly #knownDescriptors = new Map<
		string,
		PropertyDescriptor | undefined
	>();
	#knownOwnKeys?: string[];

	revivers: ReducersRevivers = {
		...revivers,
		Native: (value) => {
			assert(Array.isArray(value));
			const [address, name, isRpc] = value as unknown[];
			assert(typeof address === "number");
			assert(typeof name === "string");
			assert(typeof isRpc === "boolean");
			const target: NativeTarget = {
				[kAddress]: address,
				[kName]: name,
			};
			if (isRpc) {
				return this.bridge.createHeapRpcProxy(target);
			}
			if (name === "Promise") {
				// We'll only see `Promise`s here if we're parsing from
				// `#parseSyncResponse`. In that case, we'll want to make an async fetch
				// to actually resolve the `Promise` and get the value.
				const resPromise = this.bridge.dispatchFetch(this.bridge.url, {
					method: "POST",
					headers: {
						[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
						[CoreHeaders.OP]: ProxyOps.GET, // GET without key just gets target
						[CoreHeaders.OP_TARGET]: stringify(target, reducers),
					},
				});
				return this.#parseAsyncResponse(resPromise);
			} else {
				// See #createMediaProxy() for why this is special
				if (name === "ImagesBindingImpl") {
					return this.#createMediaProxy(target);
				}
				// Otherwise, return a `Proxy` for this target
				return this.bridge.getProxy(target);
			}
		},
	};
	/**
	 * Images bindings are some of the most complex bindings from an API perspective, other than RPC. In particular, they expose a _synchronous_ API that accepts ReadableStream arguments.
	 * Multiple synchronous APIs are chained together in a builder pattern (e.g. `await env.IMAGES.input(stream).transform(...).output(...)`) before the final `.output()` call is awaited.
	 * This breaks our assumptions around functions that accept ReadableStream arguments always being async, and so doesn't work without some special casing.
	 *
	 * Ref: https://developers.cloudflare.com/images/transform-images/bindings/
	 */
	#createMediaProxy(target: NativeTarget) {
		type Operation = {
			type: "transform" | "draw";
			arguments: unknown[];
		};
		const transformer = (
			target: {
				input: (
					stream: ReadableStream,
					operations: Operation[],
					options: ImageOutputOptions
				) => ImageTransformationResult;
			},
			stream: ReadableStream,
			operations: Operation[]
		): ImageTransformer => {
			return {
				transform: (transform: ImageTransform): ImageTransformer => {
					return transformer(target, stream, [
						...operations,
						{ type: "transform", arguments: [transform] },
					]);
				},
				draw: (image: ImageTransformer, options?: ImageDrawOptions) => {
					return transformer(target, stream, [
						...operations,
						{ type: "draw", arguments: [image, options] },
					]);
				},
				output: async (options: ImageOutputOptions) => {
					// This signature doesn't exist on the production binding, but will be intercepted in the proxy server
					return await target.input(stream, operations, options);
				},
			};
		};
		const proxy = this.bridge.getProxy(target) as any;
		const binding = {
			info: (stream: ReadableStream<Uint8Array>) => {
				return proxy["info"](stream);
			},
			input: (stream: ReadableStream<Uint8Array>) => {
				return transformer(proxy, stream, []);
			},
			get hosted(): ImagesBinding["hosted"] {
				return proxy["hosted"];
			},
		};
		return binding;
	}

	constructor(
		readonly bridge: ProxyClientBridge,
		readonly target: NativeTarget
	) {
		this.#version = bridge.version;
		this.#stringifiedTarget = stringify(this.target, reducers);
	}

	get #poisoned() {
		return this.#version !== this.bridge.version;
	}
	#assertSafe() {
		if (this.#poisoned) {
			throw poisonedError();
		}
	}

	inspect = (depth: number, options: util.InspectOptions) => {
		const details = { name: this.target[kName], poisoned: this.#poisoned };
		return `ProxyStub ${util.inspect(details, options)}`;
	};

	#maybeThrow(
		res: { status: number },
		result: unknown,
		caller: Function
	): unknown {
		if (res.status === 500) {
			if (typeof result === "object" && result !== null) {
				// Update the stack trace to include the calling location in Node
				// (as opposed to inside the proxy server) which is much more useful
				// for debugging. Specifying the original `caller` here hides our
				// internal implementation functions from the stack.
				Error.captureStackTrace(result, caller);
			}
			throw result;
		} else {
			// Returning a non-200/500 is an internal error. Note we special case
			// `Fetcher#fetch()` calls, so user can still return any status code.
			assert(res.status === 200);
			return result;
		}
	}
	async #parseAsyncResponse(resPromise: Promise<Response>): Promise<unknown> {
		const res = await resPromise;
		assert(!isClientError(res.status));

		const typeHeader = res.headers.get(CoreHeaders.OP_RESULT_TYPE);
		if (typeHeader === "Promise, ReadableStream") {
			if (res.body !== null) {
				this.bridge.trackStreamLength(res.body, res.headers);
			}
			return res.body;
		}
		assert(typeHeader === "Promise"); // Must be async

		let stringifiedResult: string;
		let unbufferedStream: ReadableStream | undefined;
		const stringifiedSizeHeader = res.headers.get(
			CoreHeaders.OP_STRINGIFIED_SIZE
		);
		if (stringifiedSizeHeader === null) {
			// No unbuffered stream
			stringifiedResult = await res.text();
		} else {
			// Response contains unbuffered `ReadableStream`
			const stringifiedSize = parseInt(stringifiedSizeHeader);
			assert(!Number.isNaN(stringifiedSize));
			assert(res.body !== null);
			const [buffer, rest] = await readPrefix(res.body, stringifiedSize);
			stringifiedResult = buffer.toString();
			// Need to `.pipeThrough()` here otherwise we'll get
			// `TypeError: Response body object should not be disturbed or locked`
			// when trying to construct a `Response` with the stream.
			// TODO(soon): add support for MINIFLARE_ASSERT_BODIES_CONSUMED here
			unbufferedStream = rest.pipeThrough(new TransformStream());
		}

		const result = parseWithReadableStreams(
			NODE_PLATFORM_IMPL,
			{ value: stringifiedResult, unbufferedStream },
			this.revivers
		);

		// We get an empty stack trace if we thread the caller through here,
		// specifying `this.#parseAsyncResponse` is good enough though, we just
		// get an extra `processTicksAndRejections` entry
		return this.#maybeThrow(res, result, this.#parseAsyncResponse);
	}
	#parseSyncResponse(syncRes: SynchronousResponse, caller: Function): unknown {
		assert(!isClientError(syncRes.status));
		assert(syncRes.body !== null);
		// Unbuffered streams should only be sent as part of async responses
		assert(syncRes.headers.get(CoreHeaders.OP_STRINGIFIED_SIZE) === null);
		if (syncRes.body instanceof ReadableStream) {
			this.bridge.trackStreamLength(syncRes.body, syncRes.headers);
			return syncRes.body;
		}

		const stringifiedResult = DECODER.decode(syncRes.body);
		const result = parseWithReadableStreams(
			NODE_PLATFORM_IMPL,
			{ value: stringifiedResult },
			this.revivers
		);
		return this.#maybeThrow(syncRes, result, caller);
	}

	get(_target: T, key: string | symbol, _receiver: unknown) {
		this.#assertSafe();

		// When `devalue` `stringify`ing `Proxy`, treat it as a `NativeTarget`
		// (allows native proxies to be used as arguments, e.g. `DurableObjectId`s)
		if (key === kAddress) {
			return this.target[kAddress];
		}
		if (key === kName) {
			return this.target[kName];
		}
		// Ignore all other symbol properties, or `then()`s. We should never return
		// `Promise`s or thenables as native targets, and want to avoid the extra
		// network call when `await`ing the proxy.
		if (typeof key === "symbol" || key === "then") {
			return undefined;
		}

		// See optimisation comments below for cases where this will be set
		const maybeKnown = this.#knownValues.get(key);
		if (maybeKnown !== undefined) {
			return maybeKnown;
		}

		// Always perform a synchronous GET, if this returns a `Promise`, we'll
		// do an asynchronous GET in the reviver
		const syncRes = this.bridge.sync.fetch(this.bridge.url, {
			method: "POST",
			headers: {
				[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
				[CoreHeaders.OP]: ProxyOps.GET,
				[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
				[CoreHeaders.OP_KEY]: key,
			},
		});
		let result: unknown;
		if (syncRes.headers.get(CoreHeaders.OP_RESULT_TYPE) === "Function") {
			result = this.#createFunction(key);
		} else {
			result = this.#parseSyncResponse(syncRes, this.get);
		}

		if (
			// Optimisation: if this property is a function, we assume constant
			// prototypes of proxied objects, so it's never going to change
			typeof result === "function" ||
			// Optimisation: if this property is a reference, we assume it's never
			// going to change. This allows us to reuse the known cache of nested
			// objects on multiple access (e.g. reusing `env["...<bucket>"]` proxy if
			// `getR2Bucket(<bucket>)` is called on the same bucket multiple times).
			isNativeTarget(result) ||
			// Same for Workers RPC proxies, which get a new stub if their session
			// closes (e.g. service bindings)
			isRpcProxyObject(result) ||
			// Once a `ReadableStream` sent across proxy, we won't be able to read it
			// again in the server, so reuse the same stream for future accesses
			// (e.g. accessing `R2ObjectBody#body` multiple times)
			result instanceof ReadableStream
		) {
			this.#knownValues.set(key, result);
		}
		return result;
	}

	has(target: T, key: string | symbol) {
		// Not technically correct, but a close enough approximation for `in`
		return this.get(target, key, undefined) !== undefined;
	}

	getOwnPropertyDescriptor(target: T, key: string | symbol) {
		this.#assertSafe();

		if (typeof key === "symbol") {
			return undefined;
		}

		// Optimisation: assume constant prototypes of proxied objects, descriptors
		// should never change after we've fetched them
		const maybeKnown = this.#knownDescriptors.get(key);
		if (maybeKnown !== undefined) {
			return maybeKnown;
		}

		const syncRes = this.bridge.sync.fetch(this.bridge.url, {
			method: "POST",
			headers: {
				[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
				[CoreHeaders.OP]: ProxyOps.GET_OWN_DESCRIPTOR,
				[CoreHeaders.OP_KEY]: key,
				[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
			},
		});
		const result = this.#parseSyncResponse(
			syncRes,
			this.getOwnPropertyDescriptor
		) as PropertyDescriptor | undefined;

		this.#knownDescriptors.set(key, result);
		return result;
	}

	ownKeys(_target: T) {
		this.#assertSafe();

		// Optimisation: assume constant prototypes of proxied objects, own keys
		// should never change after we've fetched them
		if (this.#knownOwnKeys !== undefined) {
			return this.#knownOwnKeys;
		}

		const syncRes = this.bridge.sync.fetch(this.bridge.url, {
			method: "POST",
			headers: {
				[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
				[CoreHeaders.OP]: ProxyOps.GET_OWN_KEYS,
				[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
			},
		});
		const result = this.#parseSyncResponse(syncRes, this.ownKeys) as string[];

		this.#knownOwnKeys = result;
		return result;
	}

	getPrototypeOf(_target: T) {
		this.#assertSafe();

		// Return a `null` prototype, so users know this isn't a plain object
		return null;
	}

	#createFunction(key: string) {
		// Optimisation: if the function returns a `Promise`, we know it must be
		// async (assuming all async functions always return `Promise`s). When
		// combined with the optimisation to cache known methods, this allows us to
		// perform a single async network call per invocation as opposed to three:
		// 1) Synchronously get method
		// 2) Synchronously call method returning `Promise`
		// 3) Asynchronously resolve returned `Promise`
		let knownAsync = false;
		// `{ [key]: () => {} }[key]` evaluates to a function named `key` as opposed
		// to `(anonymous)`. This is useful for debugging, as logging the function
		// will include the name.
		const func = {
			[key]: (...args: unknown[]) => {
				const result = this.#call(key, knownAsync, args, func);
				if (!knownAsync && result instanceof Promise) {
					knownAsync = true;
				}
				return result;
			},
		}[key];
		return func;
	}
	#call(
		key: string,
		knownAsync: boolean,
		args: unknown[],
		caller: Function
	): unknown {
		this.#assertSafe();

		const targetName = this.target[kName];
		const stringified = stringifyWithStreams(
			NODE_PLATFORM_IMPL,
			args,
			reducers,
			/* allowUnbufferedStream */ true
		);
		if (
			knownAsync ||
			// We assume every call with `ReadableStream`/`Blob` arguments is async.
			// Note that you can't consume `ReadableStream`/`Blob` synchronously: if
			// you tried a similar trick to `SynchronousFetcher`, blocking the main
			// thread with `Atomics.wait()` would prevent chunks being read. This
			// assumption doesn't hold for `Blob`s and `FormData#{append,set}()`, but
			// we should never expose proxies for those APIs to users.
			stringified instanceof Promise || // (instanceof Promise if buffered `ReadableStream`/`Blob`s)
			stringified.unbufferedStream !== undefined // (if at least one `ReadableStream` passed)
		) {
			return this.#asyncCall(key, stringified);
		} else {
			const result = this.#syncCall(key, stringified.value, caller);
			// See `isR2ObjectWriteHttpMetadata()` comment for why this special
			if (isR2ObjectWriteHttpMetadata(targetName, key)) {
				const arg = args[0];
				// `arg` may be a `Headers` instance from a different realm than the
				// `undici` copy Miniflare uses internally (e.g. Node's global
				// `Headers`), so check its shape rather than its prototype chain.
				assert(isHeadersLike(arg));
				assert(isHeadersLike(result));
				for (const [key, value] of result) {
					arg.set(key, value);
				}
				return; // void
			}
			return result;
		}
	}
	#syncCall(key: string, stringifiedValue: string, caller: Function): unknown {
		const argsSize = Buffer.byteLength(stringifiedValue).toString();
		const syncRes = this.bridge.sync.fetch(this.bridge.url, {
			method: "POST",
			headers: {
				[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
				[CoreHeaders.OP]: ProxyOps.CALL,
				[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
				[CoreHeaders.OP_KEY]: key,
				[CoreHeaders.OP_STRINGIFIED_SIZE]: argsSize,
				"Content-Length": argsSize,
			},
			body: stringifiedValue,
		});
		return this.#parseSyncResponse(syncRes, caller);
	}
	async #asyncCall(
		key: string,
		stringifiedAwaitable: Awaitable<StringifiedWithStream<ReadableStream>>
	): Promise<unknown> {
		const stringified = await stringifiedAwaitable;

		let resPromise: Promise<Response>;
		if (stringified.unbufferedStream === undefined) {
			const argsSize = Buffer.byteLength(stringified.value).toString();
			resPromise = this.bridge.dispatchFetch(this.bridge.url, {
				method: "POST",
				headers: {
					[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
					[CoreHeaders.OP]: ProxyOps.CALL,
					[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
					[CoreHeaders.OP_KEY]: key,
					[CoreHeaders.OP_STRINGIFIED_SIZE]: argsSize,
					"Content-Length": argsSize,
				},
				body: stringified.value,
			});
		} else {
			const encodedArgs = Buffer.from(stringified.value);
			const argsSize = encodedArgs.byteLength.toString();
			const streamSize = this.bridge.getStreamLength(
				stringified.unbufferedStream
			);
			const body = prefixStream(encodedArgs, stringified.unbufferedStream);
			resPromise = this.bridge.dispatchFetch(this.bridge.url, {
				method: "POST",
				headers: {
					[CoreHeaders.OP_SECRET]: PROXY_SECRET_HEX,
					[CoreHeaders.OP]: ProxyOps.CALL,
					[CoreHeaders.OP_TARGET]: this.#stringifiedTarget,
					[CoreHeaders.OP_KEY]: key,
					[CoreHeaders.OP_STRINGIFIED_SIZE]: argsSize,
					...(streamSize === undefined
						? {}
						: { [CoreHeaders.OP_STREAM_SIZE]: streamSize.toString() }),
				},
				duplex: "half",
				body,
			});
		}

		return this.#parseAsyncResponse(resPromise);
	}

	/** Dispatches a binding's fetch directly so WebSocket upgrades survive. */
	fetcherFetchCall(args: unknown[]) {
		let userRequest: Request | globalThis.Request;
		if (args[0] instanceof globalThis.Request) {
			const globalRequestInit = args[1] as ConstructorParameters<
				typeof globalThis.Request
			>[1];
			userRequest = new globalThis.Request(args[0], globalRequestInit);
		} else {
			// @ts-expect-error `...args` isn't type-safe here, but `undici` should
			//  validate types at runtime, and throw appropriate errors
			userRequest = new Request(...args);
		}
		const body = userRequest.body;
		// Create an internal transport request with the proxy URL. `mode` and
		// `keepalive` aren't sent over HTTP, and undici rejects exposed stream
		// bodies combined with `no-cors` or `keepalive`.
		const request = new Request(this.bridge.url, {
			method: userRequest.method,
			headers: userRequest.headers,
			redirect: userRequest.redirect,
			integrity: userRequest.integrity,
			signal: userRequest.signal,
			mode:
				body !== null && userRequest.mode === "no-cors"
					? "cors"
					: userRequest.mode,
			credentials: userRequest.credentials,
			cache: userRequest.cache,
			referrer: userRequest.referrer,
			referrerPolicy: userRequest.referrerPolicy,
			keepalive: body === null && userRequest.keepalive,
			...(body === null ? {} : { body, duplex: "half" as const }),
			cf:
				userRequest instanceof Request
					? userRequest.cf
					: ((args[1] as RequestInit | undefined)?.cf ??
						(args[0] as { cf?: RequestInit["cf"] }).cf),
		});
		// If adding new headers here, remember to `delete()` them in `ProxyServer`
		// before calling `fetch()`.
		request.headers.set(CoreHeaders.OP_ORIGINAL_URL, userRequest.url);
		request.headers.set(CoreHeaders.OP_SECRET, PROXY_SECRET_HEX);
		request.headers.set(CoreHeaders.OP, ProxyOps.CALL);
		request.headers.set(CoreHeaders.OP_TARGET, this.#stringifiedTarget);
		request.headers.set(CoreHeaders.OP_KEY, "fetch");
		return this.bridge.dispatchFetch(request);
	}
}
