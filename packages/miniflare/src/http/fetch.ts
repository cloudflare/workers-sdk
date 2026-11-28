import assert from "node:assert";
import * as undici from "undici";
import NodeWebSocket from "ws";
import { CoreHeaders, DeferredPromise } from "../workers";
import { Request } from "./request";
import { Response } from "./response";
import { coupleWebSocket, WebSocketPair } from "./websocket";
import type { RequestInfo, RequestInit } from "./request";
import type { IncomingRequestCfProperties } from "@cloudflare/workers-types/experimental";
import type http from "node:http";
import type { UndiciHeaders } from "undici/types/dispatcher";

const ignored = ["transfer-encoding", "connection", "keep-alive", "expect"];

export async function fetch(
	input: RequestInfo,
	init?: RequestInit | Request
): Promise<Response> {
	const requestInit = init as RequestInit;
	const request = new Request(input, requestInit);

	// Handle WebSocket upgrades
	if (
		request.method === "GET" &&
		request.headers.get("upgrade") === "websocket"
	) {
		return fetchWebSocket(
			request,
			requestInit?.dispatcher instanceof DispatchFetchDispatcher
				? requestInit.dispatcher
				: undefined
		);
	}

	const response = await undici.fetch(request, {
		dispatcher: requestInit?.dispatcher,
	});
	return new Response(response.body, response);
}

/** Route each WebSocket handshake without carrying runtime headers to redirects. */
async function fetchWebSocket(
	request: Request,
	dispatcher?: DispatchFetchDispatcher,
	redirects = 0
): Promise<Response> {
	const url = new URL(request.url);
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new TypeError(
			`Fetch API cannot load: ${url.toString()}\nMake sure you're using http(s):// URLs for WebSocket requests via fetch.`
		);
	}
	// `ws` doesn't use `dispatcher`, so apply runtime routing to every hop here.
	const runtimeRequest = dispatcher?.rewriteOrigin(url);
	url.protocol = url.protocol.replace("http", "ws");

	const headers = new undici.Headers();
	let protocols: string[] | undefined;
	for (const [key, value] of request.headers.entries()) {
		if (key.toLowerCase() === "sec-websocket-protocol") {
			protocols = value.split(",").map((protocol) => protocol.trim());
		} else {
			headers.append(key, value);
		}
	}
	if (runtimeRequest) {
		dispatcher?.addHeaders(headers, url.pathname + url.search);
	}

	// Follow redirects ourselves so authentication and routing are reapplied
	// only to runtime hops, leaving the application's request headers untouched.
	const ws = new NodeWebSocket(url, protocols, {
		headers: Object.fromEntries(headers.entries()),
		...(runtimeRequest ? { rejectUnauthorized: false } : {}),
	});
	const responsePromise = new DeferredPromise<
		Response | { redirectUrl: string }
	>();
	ws.once("error", (error) => {
		responsePromise.reject(error);
	});
	ws.once("upgrade", (req) => {
		try {
			const headers = convertUndiciHeadersToStandard(req.headers);
			const [worker, client] = Object.values(new WebSocketPair());
			const response = new Response(null, {
				status: 101,
				webSocket: worker,
				headers,
			});
			responsePromise.resolve(coupleWebSocket(ws, client).then(() => response));
		} catch (error) {
			ws.terminate();
			responsePromise.reject(error);
		}
	});
	ws.once("unexpected-response", (_, req) => {
		const socket = req.socket;
		const destroySocket = () => socket?.destroy();
		const discardResponse = () => {
			req.destroy();
			destroySocket();
		};
		try {
			const status = req.statusCode ?? 200;
			const location = req.headers.location;
			if (
				request.redirect === "follow" &&
				status >= 300 &&
				status < 400 &&
				location !== undefined
			) {
				// Cancelling an unstarted async iterator doesn't close its socket.
				discardResponse();
				responsePromise.resolve({ redirectUrl: location });
				return;
			}
			const headers = convertUndiciHeadersToStandard(req.headers);
			const body =
				status === 204 || status === 205 || status === 304 ? null : req;
			const response = new Response(body, { status, headers });
			if (body === null) {
				discardResponse();
			} else {
				// Nothing else uses this connection, and once the body is read it has
				// no `error` listener left, so a reset from the runtime would throw.
				req.once("end", destroySocket);
				req.once("close", destroySocket);
				req.once("error", destroySocket);
			}
			responsePromise.resolve(response);
		} catch (error) {
			discardResponse();
			responsePromise.reject(error);
		}
	});
	const response = await responsePromise;
	if ("redirectUrl" in response) {
		if (redirects === 10) {
			throw new Error("Maximum redirects exceeded");
		}
		const target = new URL(response.redirectUrl, request.url);
		if (target.protocol === "ws:" || target.protocol === "wss:") {
			target.protocol = target.protocol.replace("ws", "http");
		}
		const redirected = new Request(target, request);
		const previous = new URL(request.url);
		const sameHost = target.host === previous.host;
		// A same-host TLS upgrade can leave the simulated Worker and reach a
		// different server. Treat that runtime boundary as a credential boundary.
		const targetRuntimeRequest = dispatcher?.rewriteOrigin(new URL(target));
		if (
			!sameHost ||
			(previous.protocol === "https:" && target.protocol !== "https:") ||
			runtimeRequest !== targetRuntimeRequest
		) {
			redirected.headers.delete("Authorization");
			redirected.headers.delete("Cookie");
		}
		if (!sameHost) {
			redirected.headers.delete("Host");
		}
		return fetchWebSocket(redirected, dispatcher, redirects + 1);
	}
	return response;
}

export interface DispatchFetchOptions {
	/**
	 * Authenticate requests to the local runtime, including redirects back to
	 * it, without changing the redirectable request's application credentials.
	 * Receives the current application Authorization header, or null if absent.
	 */
	unsafeRuntimeRequestAuthorization?: (authorization: string | null) => string;
}

export type DispatchFetch = (
	input: RequestInfo,
	init?: RequestInit<Partial<IncomingRequestCfProperties>>,
	options?: DispatchFetchOptions
) => Promise<Response>;

export type AnyHeaders = http.IncomingHttpHeaders | string[];

function isIterable(
	headers: UndiciHeaders
): headers is Iterable<[string, string | string[] | undefined]> {
	return Symbol.iterator in Object(headers);
}

// See https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md?plain=1#L1151 for documentation
function convertUndiciHeadersToStandard(
	headers: NonNullable<UndiciHeaders>
): undici.Headers {
	// Array format: https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md?plain=1#L1157
	if (Array.isArray(headers)) {
		let name: string | undefined = undefined;
		let value: string | undefined = undefined;
		const standardHeaders = new undici.Headers();
		for (const element of headers) {
			if (name === undefined && value === undefined) {
				name = element;
			} else if (name !== undefined && value === undefined) {
				value = element;
			} else if (name !== undefined && value !== undefined) {
				if (!ignored.includes(name)) {
					standardHeaders.set(name, value);
				}
				name = undefined;
				value = undefined;
			}
		}
		// The string[] format for UndiciHeaders must have an even number of entries
		// https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md?plain=1#L1157
		assert(name === undefined && value === undefined);
		return standardHeaders;
	} else if (isIterable(headers)) {
		const standardHeaders = new undici.Headers();
		for (const [name, value] of headers) {
			if (!ignored.includes(name)) {
				if (value === undefined) {
					continue;
				}
				if (typeof value === "string") {
					standardHeaders.append(name, value);
				} else {
					for (const v of value) {
						standardHeaders.append(name, v);
					}
				}
			}
		}
		return standardHeaders;
	} else {
		const standardHeaders = new undici.Headers();
		for (const [name, value] of Object.entries(headers)) {
			if (!ignored.includes(name)) {
				if (value === undefined) {
					continue;
				}
				if (Array.isArray(value)) {
					for (const v of value) {
						standardHeaders.append(name, v);
					}
				} else {
					standardHeaders.append(name, String(value));
				}
			}
		}
		return standardHeaders;
	}
}

/**
 * Dispatcher created for each `dispatchFetch()` call. Ensures request origin
 * in Worker matches that passed to `dispatchFetch()`, not the address the
 * `workerd` server is listening on. Handles cases where `fetch()` redirects to
 * same origin and different external origins.
 */
export class DispatchFetchDispatcher extends undici.Dispatcher {
	private readonly cfBlobJson?: string;

	/**
	 * @param globalDispatcher 		Dispatcher to use for all non-runtime requests
	 * 												 		(rejects unauthorised certificates)
	 * @param runtimeDispatcher 	Dispatcher to use for runtime requests
	 * 														(permits unauthorised certificates)
	 * @param actualRuntimeOrigin	Origin to send all runtime requests to
	 * @param userRuntimeOrigin 	Origin to treat as runtime request
	 * 														(initial URL passed by user to `dispatchFetch()`)
	 * @param cfBlob							`request.cf` blob override for runtime requests
	 * @param options Options applied only when dispatching runtime requests
	 */
	constructor(
		private readonly globalDispatcher: undici.Dispatcher,
		private readonly runtimeDispatcher: undici.Dispatcher,
		private readonly actualRuntimeOrigin: string,
		private readonly userRuntimeOrigin: string,
		cfBlob?: IncomingRequestCfProperties,
		private readonly options?: DispatchFetchOptions
	) {
		super();
		if (cfBlob !== undefined) {
			this.cfBlobJson = JSON.stringify(cfBlob);
		}
	}

	addHeaders(
		/* mut */ headers: undici.Headers,
		path: string // Including query parameters
	) {
		// Reconstruct URL using runtime origin specified with `dispatchFetch()`
		const originalURL = this.userRuntimeOrigin + path;
		headers.set(CoreHeaders.ORIGINAL_URL, originalURL);
		headers.set(CoreHeaders.DISABLE_PRETTY_ERROR, "true");
		if (this.cfBlobJson !== undefined) {
			// Only add this header if a `cf` override was set
			headers.set(CoreHeaders.CF_BLOB, this.cfBlobJson);
		}
		const authorization = this.options?.unsafeRuntimeRequestAuthorization?.(
			headers.get("Authorization")
		);
		if (authorization !== undefined) {
			headers.set("Authorization", authorization);
		}
	}

	/**
	 * Rewrite a simulated Worker origin to the local listener.
	 * @returns Whether the rewritten URL targets the local runtime.
	 */
	rewriteOrigin(/* mut */ url: URL) {
		if (url.origin === this.userRuntimeOrigin) {
			const runtimeURL = new URL(this.actualRuntimeOrigin);
			url.protocol = runtimeURL.protocol;
			url.host = runtimeURL.host;
		}
		return url.origin === this.actualRuntimeOrigin;
	}

	dispatch(
		/* mut */ options: undici.Dispatcher.DispatchOptions,
		handler: undici.Dispatcher.DispatchHandler
	): boolean {
		let origin = String(options.origin);
		// The first request in a redirect chain will always match the user origin
		if (origin === this.userRuntimeOrigin) {
			origin = this.actualRuntimeOrigin;
		}
		if (origin === this.actualRuntimeOrigin) {
			// If this is now a request to the runtime, rewrite dispatching origin to
			// the runtime's
			options.origin = origin;

			let path = options.path;
			if (options.query !== undefined) {
				// `options.path` may include query parameters, so we need to parse it
				const url = new URL(path, "http://placeholder/");
				for (const [key, value] of Object.entries(options.query)) {
					url.searchParams.append(key, value);
				}
				path = url.pathname + url.search;
			}

			const headers = convertUndiciHeadersToStandard(options.headers ?? {});

			this.addHeaders(headers, path);

			options.headers = headers;

			// Worker handlers can have side effects even for GET/HEAD, so never
			// replay a request after a transport failure or pipeline it behind another
			options.idempotent = false;

			// Reuse successful connections for every method to avoid consuming one
			// ephemeral port per dispatch, but surface failures instead of retrying
			options.reset = false;

			// undici 7 still invokes these callbacks. The published types mark them
			// deprecated, so the names live on a local shape and the lint rule
			// does not see the deprecated declarations.
			const legacy = handler as {
				onHeaders?(
					status: number,
					rawHeaders: Buffer[],
					resume: () => void,
					statusText: string
				): boolean;
				onError?(err: Error): void;
			};
			const onHeaders = legacy.onHeaders;
			const onError = legacy.onError;
			if (onHeaders !== undefined && onError !== undefined) {
				let responseStatus = 0;
				legacy.onHeaders = function (status, rawHeaders, resume, statusText) {
					if (status >= 200) {
						// 1xx replies arrive here before the final status;
						// keep the final status >= 200
						responseStatus = status;
					}
					return onHeaders.call(this, status, rawHeaders, resume, statusText);
				};
				legacy.onError = function (err) {
					// A 421 retry aborts this connection. Ignore that abort so the
					// replayed body still matches Content-Length.
					const retryAbort =
						responseStatus === 421 &&
						err instanceof DOMException &&
						err.name === "AbortError";
					if (retryAbort) {
						return;
					}
					return onError.call(this, err);
				};
			}

			// Dispatch with runtime dispatcher to avoid certificate errors if using
			// self-signed certificate
			return this.runtimeDispatcher.dispatch(options, handler);
		} else {
			// If this wasn't a request to the runtime (e.g. redirect to somewhere
			// else), use the regular global dispatcher, without special headers
			return this.globalDispatcher.dispatch(options, handler);
		}
	}

	close(): Promise<void>;
	close(callback: () => void): void;
	async close(callback?: () => void): Promise<void> {
		await Promise.all([
			this.globalDispatcher.close(),
			this.runtimeDispatcher.close(),
		]);
		callback?.();
	}

	destroy(): Promise<void>;
	destroy(err: Error | null): Promise<void>;
	destroy(callback: () => void): void;
	destroy(err: Error | null, callback: () => void): void;
	async destroy(
		errCallback?: Error | null | (() => void),
		callback?: () => void
	): Promise<void> {
		let err: Error | null = null;
		if (typeof errCallback === "function") {
			callback = errCallback;
		}
		if (errCallback instanceof Error) {
			err = errCallback;
		}

		await Promise.all([
			this.globalDispatcher.destroy(err),
			this.runtimeDispatcher.destroy(err),
		]);
		callback?.();
	}

	get isMockActive(): boolean {
		// @ts-expect-error missing type on `MockAgent`, but exists at runtime
		return this.globalDispatcher.isMockActive ?? false;
	}
}
