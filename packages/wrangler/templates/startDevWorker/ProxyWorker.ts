import { isIP } from "node:net";
import {
	createDeferred,
	type DeferredPromise,
	isSameUserWorkerOrigin,
	PROXY_WORKER_FETCH_AUTH_SCHEME,
	rewriteUrlInHeaderValue,
	urlFromParts,
} from "../../src/api/startDevWorker/utils";
import type {
	ProxyData,
	ProxyWorkerIncomingRequestBody,
	ProxyWorkerOutgoingRequestBody,
} from "../../src/api/startDevWorker/events";

interface Env {
	PROXY_CONTROLLER: Fetcher;
	PROXY_CONTROLLER_AUTH_SECRET: string;
	DURABLE_OBJECT: DurableObjectNamespace;
	LOCAL_SERVER_HOSTNAME?: string;
	// Set when the ProxyController can never reach this Worker, so requests
	// fail with this message instead of queueing for a `play` that won't arrive.
	UNSUPPORTED_RUNTIME_MESSAGE?: string;
}

// request.cf.hostMetadata is verbose to type using the workers-types Request -- this allows us to have Request correctly typed in this scope
type Request = Parameters<
	NonNullable<
		ExportedHandler<Env, unknown, ProxyWorkerIncomingRequestBody>["fetch"]
	>
>[0];

const LIVE_RELOAD_PROTOCOL = "WRANGLER_PROXYWORKER_LIVE_RELOAD_PROTOCOL";
const LIVE_RELOAD_PATHNAME = "/cdn-cgi/live-reload";
export default {
	fetch(req, env) {
		const singleton = env.DURABLE_OBJECT.idFromName("");
		const inspectorProxy = env.DURABLE_OBJECT.get(singleton);

		return inspectorProxy.fetch(req);
	},
} as ExportedHandler<Env, unknown, ProxyWorkerIncomingRequestBody>;

export class ProxyWorker implements DurableObject {
	constructor(
		readonly state: DurableObjectState,
		readonly env: Env
	) {}

	proxyData?: ProxyData;
	requestQueue = new Map<Request, DeferredPromise<Response>>();
	requestRetryQueue = new Map<Request, DeferredPromise<Response>>();

	fetch(request: Request) {
		if (isRequestForLiveReloadWebsocket(request)) {
			// requests for live-reload websocket

			return this.handleLiveReloadWebSocket(request);
		}

		if (isRequestFromProxyController(request, this.env)) {
			// requests from ProxyController

			return this.processProxyControllerRequest(request);
		}

		if (this.env.UNSUPPORTED_RUNTIME_MESSAGE) {
			return new Response(this.env.UNSUPPORTED_RUNTIME_MESSAGE, {
				status: 503,
			});
		}

		// regular requests to be proxied
		const deferred = createDeferred<Response>();

		this.requestQueue.set(request, deferred);
		this.processQueue();

		return deferred.promise;
	}

	handleLiveReloadWebSocket(request: Request) {
		const { 0: response, 1: liveReload } = new WebSocketPair();
		const websocketProtocol =
			request.headers.get("Sec-WebSocket-Protocol") ?? "";

		this.state.acceptWebSocket(liveReload, ["live-reload"]);

		return new Response(null, {
			status: 101,
			webSocket: response,
			headers: { "Sec-WebSocket-Protocol": websocketProtocol },
		});
	}

	processProxyControllerRequest(request: Request) {
		const event = request.cf?.hostMetadata;
		switch (event?.type) {
			case "pause":
				this.proxyData = undefined;
				break;

			case "play":
				this.proxyData = event.proxyData;
				this.processQueue();
				this.state
					.getWebSockets("live-reload")
					.forEach((ws) => ws.send("reload"));

				break;
		}

		return new Response(null, { status: 204 });
	}

	/**
	 * Process requests that are being retried first, then process newer requests.
	 * Requests that are being retried are, by definition, older than requests which haven't been processed yet.
	 * We don't need to be more accurate than this re ordering, since the requests are being fired off synchronously.
	 */
	*getOrderedQueue() {
		yield* this.requestRetryQueue;
		yield* this.requestQueue;
	}

	processQueue() {
		const { proxyData } = this; // store proxyData at the moment this function was called
		if (proxyData === undefined) return;

		for (const [request, deferredResponse] of this.getOrderedQueue()) {
			this.requestRetryQueue.delete(request);
			this.requestQueue.delete(request);
			const programmaticRequest = getProgrammaticRequestAuthorization(
				request,
				this.env
			);

			// Check the original request before rewriting headers or adding the
			// developer's preview and Access credentials, including after a reload.
			if (
				proxyData.headers["cf-workers-preview-token"] !== undefined &&
				!programmaticRequest &&
				!isAllowedRemotePreviewRequest(request, this.env.LOCAL_SERVER_HOSTNAME)
			) {
				deferredResponse.resolve(
					new Response("Disallowed remote preview request", { status: 403 })
				);
				continue;
			}

			const outerUrl = new URL(request.url);
			const headers = new Headers(request.headers);
			if (programmaticRequest) {
				// Restore application authentication without exposing our secret.
				if (programmaticRequest.authorization === null) {
					headers.delete("Authorization");
				} else {
					headers.set("Authorization", programmaticRequest.authorization);
				}
			}

			// override url parts for proxying
			const userWorkerUrl = new URL(request.url);
			Object.assign(userWorkerUrl, proxyData.userWorkerUrl);

			// set request.url in the UserWorker
			const innerUrl = urlFromParts(
				proxyData.userWorkerInnerUrlOverrides ?? {},
				request.url
			);

			// rewrite requests to old miniflare paths
			// because wrangler cannot have a breaking change
			userWorkerUrl.pathname = rewriteLegacyMiniflarePath(
				userWorkerUrl.pathname
			);
			innerUrl.pathname = rewriteLegacyMiniflarePath(innerUrl.pathname);

			// Preserve client `Accept-Encoding`, rather than using Worker's default
			// of `Accept-Encoding: br, gzip`
			const encoding = request.cf?.clientAcceptEncoding;
			if (encoding !== undefined) headers.set("Accept-Encoding", encoding);

			rewriteUrlRelatedHeaders(headers, outerUrl, innerUrl);

			// Set after `rewriteUrlRelatedHeaders` so that any occurrences of the
			// outer host inside the URL's query string (e.g. `?redirect_uri=`)
			// are preserved in `request.url` inside the user worker.
			headers.set("MF-Original-URL", innerUrl.href);

			// merge proxyData headers with the request headers
			for (const [key, value] of Object.entries(proxyData.headers ?? {})) {
				if (value === undefined) continue;

				if (key.toLowerCase() === "cookie") {
					const existing = request.headers.get("cookie") ?? "";
					headers.set("cookie", `${existing};${value}`);
				} else {
					headers.set(key, value);
				}
			}

			/**
			 * Sends the request to the UserWorker and settles `deferredResponse`
			 * with the outcome — or requeues the request if the UserWorker is
			 * mid-reload. The promise chain is deliberately not awaited (`void`):
			 * we are in a loop and want to process the whole queue quickly +
			 * synchronously.
			 *
			 * A connection-level failure (the `fetch` itself rejects, so no
			 * response was received) on a same-origin GET/HEAD request is retried
			 * before being reported — see the rejection handler.
			 *
			 * Kept as a `const` arrow function: the handlers re-read
			 * `this.proxyData` across async boundaries to detect UserWorker
			 * reloads, so they need the ProxyWorker's lexical `this`.
			 *
			 * @param attempt the number of attempts that have already failed
			 * (`0` on the first try)
			 */
			const attemptUserWorkerFetch = (attempt = 0) =>
				void fetch(userWorkerUrl, new Request(request, { headers }))
					.then(
						async (res) => {
							if (attempt > 0) {
								console.warn(
									`ProxyWorker: ${request.method} ${request.url} recovered on attempt ${attempt + 1} after a dropped connection to the UserWorker`
								);
							}

							res = new Response(res.body, res);
							rewriteUrlRelatedHeaders(res.headers, innerUrl, outerUrl);

							await checkForPreviewTokenError(res, this.env, proxyData);

							// Rewriting the html decodes it, and sending it on with its
							// `Content-Encoding` would encode it again in a way that holds a
							// streamed body back, so only rewrite when there's a script to add
							if (proxyData.liveReload && isHtmlResponse(res)) {
								res = insertLiveReloadScript(request, res, this.env, proxyData);
							}

							if (isSseResponse(res)) {
								void sendMessageToProxyController(this.env, {
									type: "sseResponseDetected",
								});
							}

							deferredResponse.resolve(res);
						},
						(error: Error) => {
							// the fetch itself rejected: a connection-level failure, and no
							// response was received. Errors thrown while post-processing a
							// received response skip this handler and land in the .catch
							// below, so they are reported rather than retried and can never
							// re-run the UserWorker's handler.
							//
							// When the UserWorker origin is unchanged (i.e. this is not a
							// reload — see the same check in the .catch below), the failure
							// is most commonly the UserWorker's HTTP server closing a reused
							// keep-alive connection at the same moment this request was
							// written to it (kj's client pool idleTimeout and server
							// pipelineTimeout both default to 5s, so a connection idling ~5s
							// races the close). Retrying bodyless requests draws a fresh
							// connection and absorbs the race, mirroring the requeue in the
							// .catch for reloads: retry immediately, then once more after
							// 250ms (3 attempts in total).
							if (
								isSameUserWorkerOrigin(
									userWorkerUrl,
									this.proxyData?.userWorkerUrl
								) &&
								(request.method === "GET" || request.method === "HEAD") &&
								attempt < 2
							) {
								setTimeout(
									() => {
										// the UserWorker may have started reloading while this
										// retry was queued (even at 0ms — setTimeout defers to a
										// later task). `proxyData` carries the destination AND the
										// headers, so retrying with the captured one could reach
										// the pre-reload Worker or send a stale preview token.
										// Requeue instead and let the current proxyData rebuild it.
										if (this.proxyData !== proxyData) {
											this.requestRetryQueue.set(request, deferredResponse);
											this.processQueue();
											return;
										}

										attemptUserWorkerFetch(attempt + 1);
									},
									attempt === 0 ? 0 : 250
								);
								return;
							}

							throw error;
						}
					)
					.catch((error: Error) => {
						// errors here are from response post-processing, or connection-
						// level failures rethrown by the rejection handler above (a
						// non-retriable method, or the retry budget was exhausted)

						// we have crossed an async boundary, so proxyData may have changed
						// if proxyData.userWorkerUrl has changed, it means there is a new downstream UserWorker
						// and that this error is stale since it was for a request to the old UserWorker
						// only report the error if the request still targets the current
						// UserWorker. isSameUserWorkerOrigin compares origin (not href) so a
						// genuine error on a non-root path isn't misread as a reload — see
						// its docs.
						if (
							isSameUserWorkerOrigin(
								userWorkerUrl,
								this.proxyData?.userWorkerUrl
							)
						) {
							const attemptsNote = ` (failed after ${attempt + 1} ${
								attempt === 0 ? "attempt" : "attempts"
							})`;
							void sendMessageToProxyController(this.env, {
								type: "error",
								error: {
									name: error.name,
									message: `${request.method} ${request.url}${attemptsNote}: ${error.message}`,
									stack: error.stack,
									cause: error.cause,
								},
							});

							deferredResponse.reject(error);
						}

						// if the request can be retried (subset of idempotent requests which have no body), requeue it
						else if (request.method === "GET" || request.method === "HEAD") {
							this.requestRetryQueue.set(request, deferredResponse);
							// `play` for the replacement UserWorker may have arrived before
							// this fetch rejected. Drain now so the retry cannot be stranded;
							// if still paused, `processQueue` waits for the next `play`.
							this.processQueue();
						}

						// if the request cannot be retried, respond with 503 Service Unavailable
						// important to note, this is not an (unexpected) error -- it is an acceptable flow of local development
						// it would be incorrect to retry non-idempotent requests
						// and would require cloning all body streams to avoid stream reuse (which is inefficient but not out of the question in the future)
						// this is a good enough UX for now since it solves the most common GET use-case
						else {
							deferredResponse.resolve(
								new Response(
									"Your worker restarted mid-request. Please try sending the request again. Only GET or HEAD requests are retried automatically.",
									{
										status: 503,
										headers: { "Retry-After": "0" },
									}
								)
							);
						}
					});

			attemptUserWorkerFetch();
		}
	}
}

/**
 * Only the local preview origin may exercise the developer's remote credentials.
 * Clients without browser provenance or other browser indicators, such as curl,
 * are supported on loopback and HTTPS listeners.
 */
function isAllowedRemotePreviewRequest(
	request: Request,
	serverHostname = "localhost"
): boolean {
	const site = request.headers.get("Sec-Fetch-Site");
	if (site === "cross-site" || site === "same-site") {
		return false;
	}

	const url = new URL(request.url);
	const host = request.headers.get("Host");
	if (host === null) {
		return false;
	}

	try {
		const hostUrl = new URL(`${url.protocol}//${host}`);
		if (
			hostUrl.username !== "" ||
			hostUrl.password !== "" ||
			hostUrl.pathname !== "/" ||
			hostUrl.search !== "" ||
			hostUrl.hash !== ""
		) {
			return false;
		}

		// Wildcard listeners support LAN access by IP, but must not accept an
		// arbitrary DNS hostname that an attacker could rebind to this listener.
		const hostname = hostUrl.hostname;
		const configuredHost =
			serverHostname.includes(":") && !serverHostname.startsWith("[")
				? `[${serverHostname}]`
				: serverHostname;
		const configuredHostname = new URL(`http://${configuredHost}`).hostname;
		const wildcardListener = ["*", "0.0.0.0", "[::]"].includes(
			configuredHostname
		);
		const ip = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
		if (
			!["localhost", "127.0.0.1", "[::1]"].includes(hostname) &&
			hostname !== configuredHostname &&
			!(wildcardListener && isIP(ip) !== 0)
		) {
			return false;
		}

		const origin = request.headers.get("Origin");
		if (origin !== null) {
			return origin === hostUrl.origin;
		}
		if (site === "same-origin" || site === "none") {
			return true;
		}

		// Legacy browsers may omit both provenance headers even on loopback or
		// HTTPS. Reject recognizable browser requests before allowing CLI traffic.
		const acceptsBrowserContent = (request.headers.get("Accept") ?? "")
			.split(",")
			.some((value) => {
				const mediaType = value.split(";")[0].trim().toLowerCase();
				return (
					mediaType === "text/html" ||
					mediaType === "application/xhtml+xml" ||
					mediaType.startsWith("image/")
				);
			});
		if (
			request.headers.has("Referer") ||
			/\b(?:Mozilla|Opera)\//i.test(request.headers.get("User-Agent") ?? "") ||
			[...request.headers.keys()].some((name) => {
				// Node's fetch() adds this mode even without browser provenance.
				return (
					name.startsWith("sec-fetch-") &&
					(name !== "sec-fetch-mode" || request.headers.get(name) !== "cors")
				);
			}) ||
			acceptsBrowserContent
		) {
			return false;
		}

		// Browsers omit Fetch Metadata on non-trustworthy HTTP destinations,
		// and cross-origin GETs may also omit Origin. Do not mistake those LAN
		// requests for CLI traffic and attach the developer's credentials.
		return (
			hostUrl.protocol === "https:" ||
			["localhost", "[::1]"].includes(hostname) ||
			(isIP(ip) === 4 && ip.startsWith("127."))
		);
	} catch {
		return false;
	}
}

/** Authenticate in-process fetches and recover their application credentials. */
function getProgrammaticRequestAuthorization(request: Request, env: Env) {
	const prefix = `${PROXY_WORKER_FETCH_AUTH_SCHEME} ${env.PROXY_CONTROLLER_AUTH_SECRET} `;
	const authorization = request.headers.get("Authorization");
	if (!authorization?.startsWith(prefix)) {
		return undefined;
	}
	try {
		const originalAuthorization: unknown = JSON.parse(
			authorization.slice(prefix.length)
		);
		if (
			originalAuthorization === null ||
			typeof originalAuthorization === "string"
		) {
			return { authorization: originalAuthorization };
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function isRequestFromProxyController(req: Request, env: Env): boolean {
	return req.headers.get("Authorization") === env.PROXY_CONTROLLER_AUTH_SECRET;
}

// Miniflare v5 moved its internal endpoints under `/cdn-cgi/local/` (and
// `/__cf_local/` for endpoints that must remain reachable over tunnels). These
// map the pre-v5 paths onto their current equivalents.
const LEGACY_PATH_REWRITES: readonly [string, string][] = [
	["/cdn-cgi/handler", "/cdn-cgi/local"],
	["/cdn-cgi/mf/scheduled", "/cdn-cgi/local/scheduled"],
	["/cdn-cgi/mf/stream", "/__cf_local/stream"],
	["/cdn-cgi/mf/imagedelivery", "/__cf_local/imagedelivery"],
	["/cdn-cgi/explorer", "/cdn-cgi/local/explorer"],
];

function rewriteLegacyMiniflarePath(pathname: string): string {
	for (const [oldPrefix, newPrefix] of LEGACY_PATH_REWRITES) {
		if (pathname === oldPrefix || pathname.startsWith(`${oldPrefix}/`)) {
			return newPrefix + pathname.slice(oldPrefix.length);
		}
	}
	return pathname;
}
function isHtmlResponse(res: Response): boolean {
	return res.headers.get("content-type")?.startsWith("text/html") ?? false;
}
function isSseResponse(res: Response): boolean {
	return (
		res.headers.get("content-type")?.startsWith("text/event-stream") ?? false
	);
}
function isRequestForLiveReloadWebsocket(req: Request): boolean {
	if (new URL(req.url).pathname !== LIVE_RELOAD_PATHNAME) {
		return false;
	}

	const websocketProtocol = req.headers.get("Sec-WebSocket-Protocol");
	const isWebSocketUpgrade = req.headers.get("Upgrade") === "websocket";

	return isWebSocketUpgrade && websocketProtocol === LIVE_RELOAD_PROTOCOL;
}

function sendMessageToProxyController(
	env: Env,
	message: ProxyWorkerOutgoingRequestBody
) {
	return env.PROXY_CONTROLLER.fetch("http://dummy", {
		method: "POST",
		body: JSON.stringify(message),
	});
}

async function checkForPreviewTokenError(
	response: Response,
	env: Env,
	proxyData: ProxyData
) {
	if (response.status !== 400) {
		return;
	}

	// At this point HTMLRewriter tries to parse the compressed stream,
	// so we clone and read the text instead.
	const clone = response.clone();
	const text = await clone.text();
	// Naive string match should be good enough when combined with status code check.
	// "Invalid Workers Preview configuration" is the HTML error returned when the
	// preview token has expired. "error code: 1031" is a text/plain error returned
	// by remote bindings (e.g. Workers AI) when their underlying session has timed out.
	// Both indicate the preview session needs to be refreshed.
	if (
		text.includes("Invalid Workers Preview configuration") ||
		text.includes("error code: 1031")
	) {
		void sendMessageToProxyController(env, {
			type: "previewTokenExpired",
			proxyData,
		});
	}
}

function insertLiveReloadScript(
	request: Request,
	response: Response,
	env: Env,
	proxyData: ProxyData
) {
	const encoding = response.headers.get("Content-Encoding");
	const isIdentity = encoding?.toLowerCase() === "identity";
	if (
		response.body === null ||
		(encoding !== null &&
			!isIdentity &&
			encoding !== "gzip" &&
			encoding !== "br")
	) {
		return response;
	}

	const htmlRewriter = new HTMLRewriter();

	htmlRewriter.onDocument({
		end(end) {
			// if liveReload enabled, append a script tag
			// TODO: compare to existing nodejs implementation
			if (proxyData.liveReload) {
				const websocketUrl = new URL(request.url);
				websocketUrl.protocol =
					websocketUrl.protocol === "http:" ? "ws:" : "wss:";

				end.append(liveReloadScript, { html: true });
			}
		},
	});

	// The rewritten body leaves decoded. Miniflare's entry worker compresses it
	// again for the client, as it streams.
	const transformed = htmlRewriter.transform(response);
	if (!isIdentity) {
		transformed.headers.delete("Content-Encoding");
	}
	transformed.headers.delete("Content-Length");
	return transformed;
}

const liveReloadScript = `
<script defer type="application/javascript">
	(function() {
		var ws;
		function recover() {
			ws = null;
			setTimeout(initLiveReload, 100);
		}
		function initLiveReload() {
			if (ws) return;
			var origin = (location.protocol === "http:" ? "ws://" : "wss://") + location.host;
			ws = new WebSocket(origin + "${LIVE_RELOAD_PATHNAME}", "${LIVE_RELOAD_PROTOCOL}");
			ws.onclose = recover;
			ws.onerror = recover;
			ws.onmessage = location.reload.bind(location);
		}
		initLiveReload();
	})();
</script>
`;

/**
 * Rewrite references to URLs in request/response headers.
 *
 * This function is used to map the URLs in headers like Origin and Access-Control-Allow-Origin
 * so that this proxy is transparent to the Client Browser and User Worker.
 */
function rewriteUrlRelatedHeaders(headers: Headers, from: URL, to: URL) {
	const setCookie = headers.getAll("Set-Cookie");
	headers.delete("Set-Cookie");
	headers.forEach((value, key) => {
		if (typeof value === "string" && value.includes(from.host)) {
			headers.set(key, rewriteUrlInHeaderValue(value, from, to));
		}
	});
	for (const cookie of setCookie) {
		headers.append(
			"Set-Cookie",
			cookie.replace(
				new RegExp(`Domain=${from.hostname}($|;|,)`),
				`Domain=${to.hostname}$1`
			)
		);
	}
}
