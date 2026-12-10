import {
	fetch as undiciFetch,
	getGlobalDispatcher,
	request as undiciRequest,
} from "undici";
import {
	getRequestDispatcher as getUndiciRequestDispatcher,
	Request,
} from "undici/lib/web/fetch/request.js";
import type { Dispatcher, RequestInfo, RequestInit } from "undici";

type ProtocolDispatchOptions = Dispatcher.DispatchOptions & {
	allowH2?: boolean;
};

/**
 * Read the dispatcher carried by an Undici Request, including clones. Undici
 * stores it in a private field and does not expose a public accessor.
 */
export function getRequestDispatcher(
	input: RequestInfo
): Dispatcher | undefined {
	return input instanceof Request
		? getUndiciRequestDispatcher(input)
		: undefined;
}

/**
 * Default SDK requests to HTTP/1.1 without replacing the global dispatcher.
 * Undici 8's Agent and proxy agents honor the same per-dispatch `allowH2`
 * option that Undici uses to retry over HTTP/1.1. Keep the existing dispatcher
 * so proxy routing and mocks still work.
 */
export function getDefaultHttpDispatcher(
	dispatcher = getGlobalDispatcher()
): Dispatcher {
	function dispatch(
		options: ProtocolDispatchOptions,
		handler: Dispatcher.DispatchHandler
	): boolean {
		const dispatchOptions = { ...options, allowH2: options.allowH2 ?? false };
		return dispatcher.dispatch(dispatchOptions, handler);
	}

	return new Proxy(dispatcher, {
		get(target, key) {
			return key === "dispatch" ? dispatch : Reflect.get(target, key, target);
		},
	});
}

/** Fetch over HTTP/1.1 by default, or use an explicitly supplied dispatcher. */
export function fetch(input: RequestInfo, init?: RequestInit) {
	if (init?.dispatcher || getRequestDispatcher(input)) {
		return undiciFetch(input, init);
	}
	const dispatcher = getDefaultHttpDispatcher();
	const requestInit = init
		? new Proxy(
				{ ...init, dispatcher },
				{
					get(target, key) {
						return Reflect.has(target, key)
							? Reflect.get(target, key)
							: Reflect.get(init, key);
					},
				}
			)
		: { dispatcher };
	return undiciFetch(input, requestInit);
}

/** Send a request over HTTP/1.1 by default, or use an explicit dispatcher. */
export function request<Opaque = unknown>(
	url: string | URL,
	options?: Parameters<typeof undiciRequest<Opaque>>[1]
) {
	return undiciRequest<Opaque>(url, {
		...options,
		dispatcher: options?.dispatcher ?? getDefaultHttpDispatcher(),
	});
}
