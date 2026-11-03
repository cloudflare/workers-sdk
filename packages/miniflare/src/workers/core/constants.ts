/**
 * Reserved paths for internal Miniflare endpoints.
 *
 * Paths under `/cdn-cgi/local/` are reserved by Cloudflare's network
 * and won't conflict with user routes. Paths under `/__cf_local/` live
 * outside `/cdn-cgi/` so they remain reachable over tunnels.
 */
export const CorePaths = {
	/** Magic proxy used by getPlatformProxy */
	PLATFORM_PROXY: "/cdn-cgi/local/platform-proxy",
	/** Trigger scheduled event handlers */
	SCHEDULED: "/cdn-cgi/local/scheduled",
	/** Trigger email event handlers */
	EMAIL: "/cdn-cgi/local/email",
	/** Local explorer UI and API */
	EXPLORER: "/cdn-cgi/local/explorer",
	/** Stream video serving endpoint (outside /cdn-cgi/ for tunnel access) */
	STREAM_VIDEO: "/__cf_local/stream",
	/** Local image delivery endpoint (outside /cdn-cgi/ for tunnel access) */
	IMAGE_DELIVERY: "/__cf_local/imagedelivery",
	/** Local Direct Creator Upload completion endpoint (outside /cdn-cgi/ for tunnel access) */
	IMAGE_UPLOAD: "/__cf_local/imageupload",
	/** Public R2 bucket object serving endpoint */
	R2_PUBLIC: "/cdn-cgi/local/r2/public",
	/** S3-compatible API endpoint for local R2 buckets */
	R2_S3: "/cdn-cgi/local/r2/s3",
	/** Image transformations via URL, mirroring the production path */
	IMAGE_TRANSFORM: "/cdn-cgi/image",
} as const;

export const CoreHeaders = {
	CUSTOM_FETCH_SERVICE: "MF-Custom-Fetch-Service",
	CUSTOM_NODE_SERVICE: "MF-Custom-Node-Service",
	ORIGINAL_URL: "MF-Original-URL",
	/**
	 * Stores the original hostname when using the `upstream` option.
	 * When requests are proxied to an upstream, the `Host` header is rewritten
	 * to match the upstream. This header preserves the original hostname
	 * so Workers can access it if needed.
	 */
	ORIGINAL_HOSTNAME: "MF-Original-Hostname",
	PROXY_SHARED_SECRET: "MF-Proxy-Shared-Secret",
	DEV_REGISTRY_SECRET: "MF-Dev-Registry-Secret",
	LOOPBACK_SECRET: "MF-Loopback-Secret",
	DISABLE_PRETTY_ERROR: "MF-Disable-Pretty-Error",
	ERROR_STACK: "MF-Experimental-Error-Stack",
	/**
	 * The serialised error, URI-encoded. `workerd` drops response bodies for
	 * `HEAD` requests, so the body alone cannot carry the error out of the user
	 * Worker. Producers set this in addition to the body; consumers fall back to
	 * it whenever the body is unavailable.
	 */
	ERROR_STACK_PAYLOAD: "MF-Experimental-Error-Stack-Payload",
	ROUTE_OVERRIDE: "MF-Route-Override",
	CF_BLOB: "MF-CF-Blob",
	ACCESS_BLOB: "MF-Access-Blob",
	/** Used by the Vite plugin to pass through the original `sec-fetch-mode` header */
	SEC_FETCH_MODE: "MF-Sec-Fetch-Mode",

	// API Proxy
	OP_SECRET: "MF-Op-Secret",
	OP: "MF-Op",
	OP_TARGET: "MF-Op-Target",
	OP_KEY: "MF-Op-Key",
	OP_RESULT_TYPE: "MF-Op-Result-Type",
	OP_ORIGINAL_URL: "MF-Op-Original-URL",
} as const;

export const CoreBindings = {
	SERVICE_LOOPBACK: "MINIFLARE_LOOPBACK",
	SERVICE_USER_ROUTE_PREFIX: "MINIFLARE_USER_ROUTE_",
	SERVICE_USER_FALLBACK: "MINIFLARE_USER_FALLBACK",
	TEXT_CUSTOM_SERVICE: "MINIFLARE_CUSTOM_SERVICE",
	// Backs the Images binding (`env.IMAGES`) — see imagesLocalFetcher.
	IMAGES_BINDING_SERVICE: "MINIFLARE_IMAGES_BINDING_SERVICE",
	// Backs `fetch(url, { cf: { image } })` transforms — see cfImageLocalFetcher.
	IMAGES_FETCH_SERVICE: "MINIFLARE_IMAGES_FETCH_SERVICE",
	TEXT_UPSTREAM_URL: "MINIFLARE_UPSTREAM_URL",
	JSON_CF_BLOB: "CF_BLOB",
	JSON_ROUTES: "MINIFLARE_ROUTES",
	JSON_CDN_CGI_ALLOWED_HOSTS: "MINIFLARE_CDN_CGI_ALLOWED_HOSTS",
	JSON_LOG_LEVEL: "MINIFLARE_LOG_LEVEL",
	DURABLE_OBJECT_NAMESPACE_PROXY: "MINIFLARE_PROXY",
	DATA_PROXY_SECRET: "MINIFLARE_PROXY_SECRET",
	DATA_PROXY_SHARED_SECRET: "MINIFLARE_PROXY_SHARED_SECRET",
	DATA_DEV_REGISTRY_SECRET: "MINIFLARE_DEV_REGISTRY_SECRET",
	TRIGGER_HANDLERS: "TRIGGER_HANDLERS",
	LOG_REQUESTS: "LOG_REQUESTS",
	STRIP_DISABLE_PRETTY_ERROR: "STRIP_DISABLE_PRETTY_ERROR",
	SERVICE_LOCAL_EXPLORER: "MINIFLARE_LOCAL_EXPLORER",
	EXPLORER_DISK: "MINIFLARE_EXPLORER_DISK",
	JSON_LOCAL_EXPLORER_BINDING_MAP: "LOCAL_EXPLORER_BINDING_MAP",
	JSON_LOCAL_EXPLORER_WORKER_NAMES: "LOCAL_EXPLORER_WORKER_NAMES",
	JSON_EXPLORER_WORKER_OPTS: "MINIFLARE_EXPLORER_WORKER_OPTS",
	SERVICE_CACHE: "MINIFLARE_CACHE",
	SERVICE_DEV_CONTROL: "MINIFLARE_DEV_CONTROL",
	SERVICE_DEV_REGISTRY_PROXY: "MINIFLARE_DEV_REGISTRY_PROXY",
	JSON_TELEMETRY_CONFIG: "MINIFLARE_TELEMETRY_CONFIG",
	DEV_REGISTRY_DEBUG_PORT: "DEV_REGISTRY_DEBUG_PORT",
	DEV_REGISTRY_INSTANCE_ID: "DEV_REGISTRY_INSTANCE_ID",
	SERVICE_STREAM: "MINIFLARE_STREAM",
	SERVICE_IMAGES_DELIVERY: "MINIFLARE_IMAGES_DELIVERY",
	SERVICE_D1: "MINIFLARE_D1",
	SERVICE_FLAGSHIP: "MINIFLARE_FLAGSHIP",
	SERVICE_KV: "MINIFLARE_KV",
	SERVICE_R2: "MINIFLARE_R2",
	SERVICE_R2_PUBLIC: "MINIFLARE_R2_PUBLIC",
	SERVICE_R2_S3: "MINIFLARE_R2_S3",
	SERVICE_OBSERVABILITY_COLLECTOR: "MINIFLARE_OBSERVABILITY_COLLECTOR",
	JSON_ACCESS_BLOB_PREFIX: "MINIFLARE_ACCESS_BLOB_",
	JSON_IMAGE_URL_TRANSFORMATIONS_PREFIX: "MINIFLARE_IMAGE_URL_TRANSFORMATIONS_",
	IMAGE_URL_TRANSFORMATIONS_PASSTHROUGH:
		"MINIFLARE_IMAGE_URL_TRANSFORMATIONS_PASSTHROUGH",
	IMAGE_URL_TRANSFORMATIONS_FETCH_VIA_PUBLIC_URL:
		"MINIFLARE_IMAGE_URL_TRANSFORMATIONS_FETCH_VIA_PUBLIC_URL",
	TEXT_FALLBACK_WORKER_NAME: "MINIFLARE_FALLBACK_WORKER_NAME",
	SERVICE_EMAIL_STORE: "MINIFLARE_EMAIL_STORE",
	// Prefix for the local explorer's direct service bindings to each user
	// worker in this instance to invoke handlers (e.g email()).
	SERVICE_EXPLORER_USER_WORKER_PREFIX: "MINIFLARE_EXPLORER_USER_WORKER_",
} as const;

export const ProxyOps = {
	// Open the Cap'n Web WebSocket session used for asynchronous operations
	CONNECT: "CONNECT",
	// Synchronously get a property of the target
	GET: "GET",
	// Synchronously get the descriptor for a property of the target
	GET_OWN_DESCRIPTOR: "GET_OWN_DESCRIPTOR",
	// Synchronously get the target's own property names
	GET_OWN_KEYS: "GET_OWN_KEYS",
	// Synchronously call a method on the target
	CALL: "CALL",
} as const;
export const ProxyAddresses = {
	GLOBAL: 0, // globalThis
	ENV: 1, // env
	USER_START: 2,
} as const;

/**
 * Methods `ProxyServer` exposes over its Cap'n Web session. Values exchanged
 * with `call()` and `resolve()` reference "heap" objects and types Cap'n Web
 * doesn't support using {@link ProxyEncoded} values.
 */
export interface ProxyRpcApi {
	/** Returns the "heap" object at `address` for use as a Cap'n Web stub. */
	stub(address: number): unknown;
	/** Waits for the `Promise` at `address`, removing it from the "heap". */
	resolve(address: number): Promise<unknown>;
	/** Calls method `key` of the "heap" object at `address`. */
	call(address: number, key: string, args: unknown[]): Promise<unknown>;
	/** Removes objects from the "heap", allowing them to be garbage collected. */
	free(addresses: number[]): void;
}

// Plain objects with this as their only key encode values Cap'n Web can't
// serialise itself. The value is a `[type, ...data]` tuple:
// - `["Handle", address, name, isRpc]`: "heap" object. `isRpc` objects (e.g.
//   service bindings, Durable Object stubs, `RpcTarget`s and functions) speak
//   Workers RPC, so are used through Cap'n Web stubs. Clients only send
//   `["Handle", address]`.
// - `["Map", entries]`, `["Set", values]`, `["RegExp", source, flags]`
// - `["Object", entries]`: plain object with keys Cap'n Web would drop to
//   prevent prototype pollution (e.g. `constructor`)
// - `["File", blob, name, lastModified]`
// - `["Stream", stream, length]`: `ReadableStream` with a known length, which
//   some APIs (e.g. `R2Bucket#put()`) require
// - `["String", stream]`, `["Bytes", stream, type]`: large values sent as
//   streams, as `workerd` rejects WebSocket messages over 32 MiB
export const PROXY_ENCODED_KEY = "__miniflareProxy";
export type ProxyEncoded = { [PROXY_ENCODED_KEY]: [string, ...unknown[]] };

export function isProxyEncoded(value: unknown): value is ProxyEncoded {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const record = value as Partial<ProxyEncoded>;
	return (
		Object.hasOwn(record, PROXY_ENCODED_KEY) &&
		Object.keys(record).length === 1 &&
		Array.isArray(record[PROXY_ENCODED_KEY])
	);
}

// Cap'n Web only revives the names of built-in errors. Other names are sent in
// this property, then restored by the client.
export const PROXY_ERROR_NAME_KEY = "__miniflareErrorName";

/**
 * Recovers the serialised error a Worker put in `ERROR_STACK_PAYLOAD`, for the
 * cases where the response body carrying it has been dropped (`HEAD` requests).
 * Returns `null` when the header is absent or malformed, so callers can fall
 * back rather than surfacing a decoding failure as the Worker's error.
 */
export function decodeErrorPayload(response: {
	headers: { get(name: string): string | null };
}): string | null {
	const payload = response.headers.get(CoreHeaders.ERROR_STACK_PAYLOAD);
	if (payload === null) {
		return null;
	}
	try {
		return decodeURIComponent(payload);
	} catch {
		return null;
	}
}

// ### Proxy Special Cases
// The proxy supports serialising `Request`/`Response`s for the Cache API. It
// doesn't support serialising `WebSocket`s though. Rather than attempting this,
// we call `Fetcher#fetch()` using `dispatchFetch()` directly, using the passed
// request. This gives us WebSocket support, and is much more efficient, since
// there's no need to serialise the `Request`/`Response`: we just pass
// everything to `dispatchFetch()` and return what that gives us.
export function isFetcherFetch(targetName: string, key: string) {
	// `DurableObject` and `WorkerRpc` are the internal names of `DurableObjectStub`:
	// https://github.com/cloudflare/workerd/blob/62b9ceee4c94d2b238692397dc4f604fef84f474/src/workerd/api/actor.h#L86
	// https://github.com/cloudflare/workerd/blob/62b9ceee4c94d2b238692397dc4f604fef84f474/src/workerd/api/worker-rpc.h#L30
	return (
		(targetName === "Fetcher" ||
			targetName === "DurableObject" ||
			targetName === "WorkerRpc") &&
		key === "fetch"
	);
}
// `DevControl` RPC calls wait on Durable Object work (e.g. eviction waits for
// `waitUntil()` promises), which may in turn be waiting on Node.js (service
// bindings, outbound handlers). They must be async: blocking the Node.js event
// loop with `Atomics.wait()` would deadlock until workerd times out.
export function isDevControlCall(targetName: string, key: string) {
	return (
		targetName === "Fetcher" &&
		(key === "evictDurableObject" || key === "execDurableObjectSql")
	);
}
// `R2Object#writeHttpMetadata()` is one of the few functions that mutates its
// arguments. This would be proxied correctly if the argument were a native
// target proxy itself, but `Headers` can be constructed in Node. Instead, we
// respond with the updated headers in the proxy server, then copy them to the
// original argument on the client.
export function isR2ObjectWriteHttpMetadata(targetName: string, key: string) {
	// `HeadResult` and `GetResult` are the internal names of `R2Object` and `R2ObjectBody` respectively:
	// https://github.com/cloudflare/workerd/blob/ae612f0563d864c82adbfa4c2e5ed78b547aa0a1/src/workerd/api/r2-bucket.h#L210
	// https://github.com/cloudflare/workerd/blob/ae612f0563d864c82adbfa4c2e5ed78b547aa0a1/src/workerd/api/r2-bucket.h#L263-L264
	return (
		(targetName === "HeadResult" || targetName === "GetResult") &&
		key === "writeHttpMetadata"
	);
}

/**
 * See #createMediaProxy() comment for why this is special
 */
export function isImagesInput(targetName: string, key: string) {
	return targetName === "ImagesBindingImpl" && key === "input";
}

// Durable Object stubs are Workers RPC targets, but `id` and `name` are
// synchronous properties of the stub itself. The internal names are
// "DurableObject" and "WorkerRpc".
// https://github.com/cloudflare/workerd/blob/62b9ceee/src/workerd/api/actor.h#L86
// https://github.com/cloudflare/workerd/blob/62b9ceee/src/workerd/api/worker-rpc.h#L30
export function isDurableObjectStub(targetName: string) {
	return targetName === "DurableObject" || targetName === "WorkerRpc";
}
