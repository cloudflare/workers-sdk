import assert from "node:assert";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
	DELETE,
	GET,
	HttpError,
	MiniflareDurableObject,
	POST,
	PUT,
	Router,
	SharedBindings,
} from "miniflare:shared";
import { isQuickActionName } from "./quick-action-names";
import type { Fetcher } from "@cloudflare/workers-types/experimental";
import type {
	MiniflareDurableObjectCf,
	MiniflareDurableObjectEnv,
	RouteHandler,
	TimerHandle,
} from "miniflare:shared";

interface BrowserSessionEnv extends MiniflareDurableObjectEnv {
	[SharedBindings.MAYBE_SERVICE_LOOPBACK]: Fetcher;
}

interface Env {
	[SharedBindings.MAYBE_SERVICE_LOOPBACK]: Fetcher;
	BrowserSession: DurableObjectNamespace;
}

export type SessionInfo = {
	wsEndpoint: string;
	sessionId: string;
	startTime: number;
	recording?: boolean;
	connectionId?: string;
	connectionStartTime?: number;
};

class InvalidBooleanParamError extends HttpError {
	constructor(
		readonly param: string,
		received: string
	) {
		super(400, `Invalid input: expected boolean, received ${received}`);
	}

	override toResponse(): Response {
		return Response.json(
			{
				success: false,
				errors: [
					{ code: 7001, message: this.message, path: ["query", this.param] },
				],
				result: {},
			},
			{ status: 400 }
		);
	}
}

function parseBooleanParam(url: URL, param: string): boolean {
	const values = url.searchParams.getAll(param);
	if (values.length === 0) {
		return false;
	}
	if (values.length > 1) {
		throw new InvalidBooleanParamError(param, "array");
	}
	const [value] = values;
	if (value === "") {
		throw new InvalidBooleanParamError(param, "null");
	}
	const normalized = value.trim().toLowerCase();
	if (normalized !== "true" && normalized !== "false") {
		throw new InvalidBooleanParamError(param, "string");
	}
	return normalized === "true";
}

function isClosed(ws: WebSocket | undefined): boolean {
	return !ws || ws.readyState === WebSocket.CLOSED;
}

function chromeBaseUrl(wsEndpoint: string): string {
	const u = new URL(wsEndpoint.replace("ws://", "http://"));
	return `http://${u.host}`;
}

// Substrings of workerd / underlying kj socket error messages that indicate
// a transient connection failure and are safe to retry. Matched
// case-insensitively against `Error.message`.
const RETRYABLE_FETCH_ERROR_SUBSTRINGS = [
	// kj/async-io-win32.c++ ConnectEx (#1225) — the remote socket refused us.
	// Surfaces on Windows when Chrome announced the DevTools URL but isn't
	// quite accepting connections yet.
	"connection refused",
	"remote computer refused",
	// kj/async-io-win32.c++ WSARecv (#64) — the connection went away mid-read.
	"network name is no longer available",
	// Generic workerd disconnect classifications.
	"network connection lost",
	"disconnected",
];

function isRetryableFetchError(error: unknown): boolean {
	const message = (error as { message?: string } | undefined)?.message;
	if (typeof message !== "string") {
		return false;
	}
	const lower = message.toLowerCase();
	return RETRYABLE_FETCH_ERROR_SUBSTRINGS.some((needle) =>
		lower.includes(needle)
	);
}

const MAX_BODY_PREVIEW = 2000;

function truncateBody(text: string): string {
	if (text.length <= MAX_BODY_PREVIEW) {
		return text;
	}
	return `${text.slice(0, MAX_BODY_PREVIEW)}... (truncated, ${text.length} bytes total)`;
}

/**
 * Read a JSON response with diagnostic error reporting.
 *
 * Standard `await resp.json()` produces opaque "Unexpected token X, ..."
 * errors when an upstream returns non-JSON (e.g. a 500 with a stack-trace
 * text body from the loopback `/browser/launch` handler when Chrome fails
 * to start). This helper reads the body as text first, includes the status
 * and (truncated) text in any thrown error, and chains the original
 * `SyntaxError` via `cause` so the underlying parse failure is still
 * inspectable.
 */
async function parseJsonResponse<T = unknown>(
	resp: Response,
	context: string
): Promise<T> {
	const text = await resp.text();
	if (!resp.ok) {
		throw new Error(
			`${context}: upstream returned ${resp.status} ${resp.statusText}\n${truncateBody(text)}`
		);
	}
	try {
		return JSON.parse(text) as T;
	} catch (cause) {
		throw new Error(
			`${context}: expected JSON, got non-JSON response (${resp.status} ${resp.statusText})\n${truncateBody(text)}`,
			{ cause }
		);
	}
}

/**
 * Wrapper around `fetch` that retries on transient connection failures.
 *
 * On Windows, the first fetches from this worker to a freshly-launched
 * Chrome process can occasionally fail with `ConnectEx (#1225)` or
 * `WSARecv (#64)` even after the readiness probe in `launchBrowser` has
 * succeeded. We retry a small number of times with exponential backoff so
 * those transient failures don't surface as `/v1/acquire` errors to the
 * user worker.
 */
async function fetchWithConnectRetry(
	url: string | URL,
	init?: RequestInit,
	{
		maxAttempts = 5,
		baseDelayMs = 25,
		maxDelayMs = 250,
	}: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number } = {}
): Promise<Response> {
	let lastError: unknown;
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		try {
			return await fetch(url, init);
		} catch (e) {
			lastError = e;
			if (!isRetryableFetchError(e) || attempt === maxAttempts - 1) {
				break;
			}
			const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
	throw lastError;
}

// Reserved codes 1005 (No Status Received) and 1006 (Abnormal Closure) are
// valid in CloseEvent but throw InvalidAccessError when passed to .close().
function forwardClose(target?: WebSocket, e?: CloseEvent) {
	if (!target || target.readyState === WebSocket.CLOSED) {
		return;
	}
	if (!e?.code || e?.code === 1005 || e?.code === 1006) {
		target.close();
	} else {
		target.close(e.code, e.reason);
	}
}

function isBrowserClose(data: unknown): boolean {
	if (typeof data !== "string" || !data.includes("Browser.close")) {
		return false;
	}
	try {
		return (
			(JSON.parse(data) as { method?: unknown }).method === "Browser.close"
		);
	} catch {
		return false;
	}
}

/**
 * Forwards a client's CDP messages to Chrome. For a recorded session, a
 * `Browser.close` and everything after it are held back until the recorder
 * has received the events Chrome already has, as a busy page only delivers
 * them once it's idle.
 */
class ChromeForwarder {
	#closing?: Promise<void>;

	/**
	 * @param send Sends a message to Chrome.
	 * @param stopRecording Flushes the session's recording, or `undefined` if
	 * the session isn't recorded and nothing needs holding back.
	 */
	constructor(
		readonly send: (data: string) => void,
		readonly stopRecording: (() => Promise<void>) | undefined
	) {}

	forward(data: string): void {
		if (
			this.#closing === undefined &&
			this.stopRecording !== undefined &&
			isBrowserClose(data)
		) {
			this.#closing = this.stopRecording();
		}
		if (this.#closing === undefined) {
			this.send(data);
		} else {
			this.#closing = this.#closing.then(() => {
				try {
					this.send(data);
				} catch {}
			});
		}
	}

	afterForwarding(callback: () => void): void {
		if (this.#closing === undefined) {
			callback();
		} else {
			void this.#closing.then(callback);
		}
	}
}

export class BrowserSession extends MiniflareDurableObject<BrowserSessionEnv> {
	sessionInfo?: SessionInfo;
	chromeWs?: WebSocket;
	legacyServerWs?: WebSocket;
	wss: Array<{ chrome: WebSocket; server: WebSocket }> = [];
	#statusTimeout: TimerHandle | undefined;

	// --- Internal routes (called by module handler, not user-facing) ---

	@POST("/session-info")
	setSessionInfoRoute: RouteHandler = async (req) => {
		this.sessionInfo = await req.json<SessionInfo>();
		// Establish a persistent WebSocket to Chrome's DevTools endpoint.
		// This serves as the health indicator for the session and is reused
		// by the legacy chunked-framing client (/v1/connectDevtools).
		const wsUrl = this.sessionInfo.wsEndpoint.replace("ws://", "http://");
		const resp = await fetchWithConnectRetry(wsUrl, {
			headers: { Upgrade: "websocket" },
		});
		assert(resp.webSocket !== null, "Expected a WebSocket response");
		this.chromeWs = resp.webSocket;
		this.chromeWs.accept();
		// Forward Chrome messages to whatever legacyServerWs is currently connected.
		// Set up once here so reconnects don't accumulate duplicate listeners.
		this.chromeWs.addEventListener("message", (m) => {
			if (!this.legacyServerWs) {
				return;
			}
			const string = new TextEncoder().encode(m.data as string);
			const data = new Uint8Array(string.length + 4);
			const view = new DataView(data.buffer);
			view.setUint32(0, string.length, true);
			data.set(string, 4);
			this.legacyServerWs.send(data);
		});
		this.chromeWs.addEventListener("close", (e) => {
			this.closeSession(e);
		});
		this.#scheduleStatusCheck();
		return new Response(null, { status: 204 });
	};

	@GET("/session-info")
	getSessionInfoRoute: RouteHandler = async () => {
		if (isClosed(this.chromeWs)) {
			this.closeSession();
		}
		if (!this.sessionInfo) {
			return new Response(null, { status: 204 });
		}
		return Response.json(this.sessionInfo);
	};

	@GET("/v1/connectDevtools")
	connectDevtools: RouteHandler = async () => {
		assert(
			this.sessionInfo !== undefined,
			"sessionInfo must be set before connecting"
		);
		assert(
			this.chromeWs !== undefined,
			"chromeWs must be established before connecting"
		);
		if (this.legacyServerWs !== undefined) {
			throw new HttpError(409, "WebSocket already initialized");
		}

		const webSocketPair = new WebSocketPair();
		const [client, server] = Object.values(webSocketPair);

		server.accept();

		const forwarder = new ChromeForwarder(
			(data) => this.chromeWs?.send(data),
			this.#getRecordingFlush()
		);
		server.addEventListener("message", (m) => {
			if (m.data === "ping") {
				return;
			}
			forwarder.forward(
				new TextDecoder().decode((m.data as ArrayBuffer).slice(4))
			);
		});
		server.addEventListener("close", (e) => {
			forwarder.afterForwarding(() => this.closeWebSockets(e));
		});
		this.legacyServerWs = server;
		this.sessionInfo.connectionId = crypto.randomUUID();
		this.sessionInfo.connectionStartTime = Date.now();

		return new Response(null, {
			status: 101,
			webSocket: client,
			headers: { "cf-browser-session-id": this.name },
		});
	};

	@GET("/v1/devtools/browser/:sessionId/json/version")
	jsonVersion: RouteHandler = async () => {
		return this.#proxyJsonRequest("/json/version");
	};

	@GET("/v1/devtools/browser/:sessionId/json/list")
	jsonList: RouteHandler = async () => {
		return this.#proxyJsonRequest("/json/list");
	};

	@GET("/v1/devtools/browser/:sessionId/json")
	jsonAlias: RouteHandler = async () => {
		return this.#proxyJsonRequest("/json/list");
	};

	@GET("/v1/devtools/browser/:sessionId/json/protocol")
	jsonProtocol: RouteHandler = async () => {
		return this.#proxyJsonRequest("/json/protocol");
	};

	@PUT("/v1/devtools/browser/:sessionId/json/new")
	jsonNew: RouteHandler = async (_req, _params, url) => {
		return this.#proxyJsonRequest(
			`/json/new?${new URLSearchParams({ url: url.searchParams.get("url") ?? "" })}`,
			"PUT"
		);
	};

	@GET("/v1/devtools/browser/:sessionId/json/activate/:targetId")
	jsonActivate: RouteHandler<{ targetId: string }> = async (_req, params) => {
		return this.#proxyJsonRequest(`/json/activate/${params?.targetId}`);
	};

	@GET("/v1/devtools/browser/:sessionId/json/close/:targetId")
	jsonClose: RouteHandler<{ targetId: string }> = async (_req, params) => {
		return this.#proxyJsonRequest(`/json/close/${params?.targetId}`);
	};

	@GET("/v1/devtools/browser/:sessionId/page/:pageId")
	pageWebSocket: RouteHandler<{ pageId: string }> = async (_req, params) => {
		if (!this.sessionInfo) {
			return Response.json({ error: "Browser not found" }, { status: 404 });
		}
		return this.#proxyRawWebSocket(
			`${chromeBaseUrl(this.sessionInfo.wsEndpoint).replace("http://", "ws://")}/devtools/page/${params?.pageId}`
		);
	};

	@DELETE("/v1/devtools/browser/:sessionId")
	closeBrowser: RouteHandler = async () => {
		// Browser.close CDP doesn't reliably kill Chrome, so we kill via loopback
		// instead. The DO returns immediately so it stays idle while the
		// module-level binding worker waits for Chrome to fully exit.
		if (this.sessionInfo) {
			const closeUrl = new URL("http://localhost/browser/close");
			closeUrl.searchParams.set("sessionId", this.sessionInfo.sessionId);
			void this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(closeUrl, {
				method: "POST",
			});
		}
		return Response.json({ status: "closed" });
	};

	@GET("/v1/devtools/session/:sessionId")
	sessionDetail: RouteHandler = async () => {
		if (!this.sessionInfo) {
			return Response.json({ error: "Session not found" }, { status: 404 });
		}
		return Response.json({
			sessionId: this.sessionInfo.sessionId,
			startTime: this.sessionInfo.startTime,
			connectionId: this.sessionInfo.connectionId,
			connectionStartTime: this.sessionInfo.connectionStartTime,
		});
	};

	@GET("/v1/devtools/browser/:sessionId")
	connect: RouteHandler = async (_req) => {
		assert(
			this.sessionInfo !== undefined,
			"sessionInfo must be set before connecting"
		);

		const wsUrl = this.sessionInfo.wsEndpoint.replace("ws://", "http://");
		const connectionId = crypto.randomUUID();
		const resp = await this.#proxyRawWebSocket(wsUrl, () => {
			// A newer connection may have replaced this one
			if (this.sessionInfo?.connectionId === connectionId) {
				this.sessionInfo.connectionId = undefined;
				this.sessionInfo.connectionStartTime = undefined;
			}
		});

		this.sessionInfo.connectionId = connectionId;
		this.sessionInfo.connectionStartTime = Date.now();

		return new Response(null, {
			status: resp.status,
			webSocket: resp.webSocket,
			headers: { "cf-browser-session-id": this.name },
		});
	};

	closeWebSockets(e?: CloseEvent) {
		forwardClose(this.legacyServerWs, e);
		for (const { chrome, server } of this.wss) {
			forwardClose(chrome, e);
			forwardClose(server, e);
		}
		this.legacyServerWs = undefined;
		this.wss = [];
		if (this.sessionInfo) {
			this.sessionInfo.connectionId = undefined;
			this.sessionInfo.connectionStartTime = undefined;
		}
	}

	closeSession(e?: CloseEvent) {
		if (this.#statusTimeout !== undefined) {
			this.timers.clearTimeout(this.#statusTimeout);
			this.#statusTimeout = undefined;
		}
		this.closeWebSockets(e);
		forwardClose(this.chromeWs, e);
		this.chromeWs = undefined;
		this.sessionInfo = undefined;
	}

	async #proxyRawWebSocket(
		targetWsUrl: string,
		onClose?: () => void
	): Promise<Response> {
		const response = await fetchWithConnectRetry(
			targetWsUrl.replace("ws://", "http://"),
			{
				headers: { Upgrade: "websocket" },
			}
		);

		assert(response.webSocket !== null, "Expected a WebSocket response");
		const chrome = response.webSocket;
		chrome.accept();

		const webSocketPair = new WebSocketPair();
		const [client, server] = Object.values(webSocketPair);
		server.accept();

		const pair = { chrome, server };
		this.wss.push(pair);

		const forwarder = new ChromeForwarder(
			(data) => chrome.send(data),
			this.#getRecordingFlush()
		);
		chrome.addEventListener("message", (m) => server.send(m.data as string));
		server.addEventListener("message", (m) =>
			forwarder.forward(m.data as string)
		);
		server.addEventListener("close", (e) => {
			forwarder.afterForwarding(() => {
				forwardClose(chrome, e);
				forwardClose(server, e);
				this.wss = this.wss.filter((p) => p !== pair);
				onClose?.();
			});
		});
		chrome.addEventListener("close", (e) => {
			forwardClose(server, e);
			forwardClose(chrome, e);
			this.wss = this.wss.filter((p) => p !== pair);
			onClose?.();
		});

		return new Response(null, { status: 101, webSocket: client });
	}

	/**
	 * @returns A function that flushes this session's recording, or `undefined`
	 * if the session isn't recorded, so unrecorded sessions skip the loopback
	 * round trip when closing.
	 */
	#getRecordingFlush(): (() => Promise<void>) | undefined {
		if (!this.sessionInfo?.recording) {
			return undefined;
		}
		const url = new URL("http://localhost/browser/recording/stop");
		url.searchParams.set("sessionId", this.sessionInfo.sessionId);
		return async () => {
			try {
				await this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(url, {
					method: "POST",
				});
			} catch {
				// Closing must go ahead even if the recording can't be flushed.
			}
		};
	}

	async #proxyJsonRequest(
		chromePath: string,
		method = "GET"
	): Promise<Response> {
		if (!this.sessionInfo) {
			return Response.json({ error: "Browser not found" }, { status: 404 });
		}
		const resp = await fetchWithConnectRetry(
			`${chromeBaseUrl(this.sessionInfo.wsEndpoint)}${chromePath}`,
			{ method }
		);
		return new Response(await resp.text(), {
			status: resp.status,
			headers: { "Content-Type": "application/json" },
		});
	}

	async #checkStatus() {
		if (this.sessionInfo) {
			const url = new URL("http://localhost/browser/status");
			url.searchParams.set("sessionId", this.sessionInfo.sessionId);
			const resp =
				await this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(url);
			if (!resp.ok) {
				this.closeSession();
			}
		}
	}

	#scheduleStatusCheck() {
		if (this.#statusTimeout !== undefined) {
			return;
		}
		this.#statusTimeout = this.timers.setTimeout(async () => {
			this.#statusTimeout = undefined;
			await this.#checkStatus();
			if (this.chromeWs) {
				this.#scheduleStatusCheck();
			}
		}, 1000);
	}
}

class BrowserRenderingRouter extends Router {
	constructor(private readonly env: Env) {
		super();
	}

	#callSession(
		sessionId: string,
		request: Request<unknown, unknown>
	): Promise<Response> {
		const cf: MiniflareDurableObjectCf = { miniflare: { name: sessionId } };
		const stub = this.env.BrowserSession.get(
			this.env.BrowserSession.idFromName(sessionId)
		);
		return stub.fetch(request as Request, {
			cf: cf as Record<string, unknown>,
		});
	}

	#fetchSession(
		sessionId: string,
		path: string,
		init?: RequestInit
	): Promise<Response> {
		const cf: MiniflareDurableObjectCf = { miniflare: { name: sessionId } };
		const stub = this.env.BrowserSession.get(
			this.env.BrowserSession.idFromName(sessionId)
		);
		return stub.fetch(`http://placeholder${path}`, {
			...init,
			cf: cf as Record<string, unknown>,
		});
	}

	async #acquireSession(url: URL): Promise<SessionInfo> {
		const launchUrl = new URL("http://localhost/browser/launch");
		if (parseBooleanParam(url, "recording")) {
			launchUrl.searchParams.set("recording", "true");
		}
		const resp =
			await this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(launchUrl);
		const sessionInfo = await parseJsonResponse<SessionInfo>(
			resp,
			"Failed to launch local browser via miniflare loopback (/browser/launch)"
		);
		await this.#fetchSession(sessionInfo.sessionId, "/session-info", {
			method: "POST",
			body: JSON.stringify(sessionInfo),
		});
		return sessionInfo;
	}

	async #getActiveSessions() {
		const sessionIdsResp = await this.env[
			SharedBindings.MAYBE_SERVICE_LOOPBACK
		].fetch("http://localhost/browser/sessionIds");
		const sessionIds = await parseJsonResponse<string[]>(
			sessionIdsResp,
			"Failed to list active browser sessions via miniflare loopback (/browser/sessionIds)"
		);

		const sessions = await Promise.all(
			sessionIds.map(async (sessionId) => {
				const resp = await this.#fetchSession(sessionId, "/session-info");
				if (resp.status === 204) {
					return null;
				}
				const sessionInfo = await parseJsonResponse<SessionInfo>(
					resp,
					`Failed to read session-info for browser session ${sessionId}`
				);
				return {
					sessionId: sessionInfo.sessionId,
					startTime: sessionInfo.startTime,
					connectionId: sessionInfo.connectionId,
					connectionStartTime: sessionInfo.connectionStartTime,
				};
			})
		);

		return sessions.filter(Boolean);
	}

	@GET("/v1/acquire")
	acquireRoute: RouteHandler = async (_req, _params, url) => {
		const sessionInfo = await this.#acquireSession(url);
		return Response.json({ sessionId: sessionInfo.sessionId });
	};

	@GET("/v1/sessions")
	sessionsRoute: RouteHandler = async () => {
		return Response.json({ sessions: await this.#getActiveSessions() });
	};

	@GET("/v1/limits")
	limitsRoute: RouteHandler = async () => {
		return Response.json({
			maxConcurrentSessions: 6,
			allowedBrowserAcquisitions: 6,
			timeUntilNextAllowedBrowserAcquisition: 0,
		});
	};

	@GET("/v1/history")
	historyRoute: RouteHandler = async () => {
		return Response.json([]);
	};

	@GET("/v1/devtools/session")
	sessionListRoute: RouteHandler = async () => {
		return Response.json(await this.#getActiveSessions());
	};

	@GET("/v1/connectDevtools")
	connectDevtoolsRoute: RouteHandler = async (req, _params, url) => {
		const sessionId = url.searchParams.get("browser_session");
		if (!sessionId) {
			return new Response("browser_session must be set", { status: 400 });
		}
		return this.#callSession(sessionId, req);
	};

	@POST("/v1/devtools/browser")
	acquireBrowserRoute: RouteHandler = async (_req, _params, url) => {
		const sessionInfo = await this.#acquireSession(url);
		return Response.json({ sessionId: sessionInfo.sessionId });
	};

	@GET("/v1/devtools/browser")
	connectBrowserRoute: RouteHandler = async (req, _params, url) => {
		const sessionInfo = await this.#acquireSession(url);
		const doUrl = new URL(req.url);
		doUrl.pathname = `/v1/devtools/browser/${sessionInfo.sessionId}`;
		return this.#callSession(
			sessionInfo.sessionId,
			new Request(doUrl, {
				method: req.method,
				headers: {
					...Object.fromEntries(req.headers),
					"x-session-id": sessionInfo.sessionId,
				},
			})
		);
	};

	@GET("/v1/devtools/session/:sessionId")
	sessionDetailRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		return this.#callSession(params.sessionId, req);
	};

	@DELETE("/v1/devtools/browser/:sessionId")
	closeBrowserRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		const { sessionId } = params;
		// The DO sends the kill signal and returns immediately, keeping
		// it idle so WebSocket close events can propagate to the user.
		await this.#callSession(sessionId, req);
		// Poll until Chrome has exited so the session list is clean
		for (let i = 0; i < 50; i++) {
			const statusUrl = new URL("http://localhost/browser/status");
			statusUrl.searchParams.set("sessionId", sessionId);
			const statusResp =
				await this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(statusUrl);
			if (statusResp.status === 410) {
				break;
			}
			await new Promise((r) => setTimeout(r, 100));
		}
		return Response.json({ status: "closed" });
	};

	@GET("/v1/devtools/browser/:sessionId")
	connectBrowserSessionRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params,
		_url
	) => {
		const doUrl = new URL(req.url);
		return this.#callSession(params.sessionId, new Request(doUrl, req));
	};

	@GET("/v1/devtools/browser/:sessionId/json/version")
	jsonVersionRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/json/list")
	jsonListRoute: RouteHandler<{ sessionId: string }> = async (req, params) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/json")
	jsonAliasRoute: RouteHandler<{ sessionId: string }> = async (req, params) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/json/protocol")
	jsonProtocolRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		return this.#callSession(params.sessionId, req);
	};

	@PUT("/v1/devtools/browser/:sessionId/json/new")
	jsonNewRoute: RouteHandler<{ sessionId: string }> = async (req, params) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/json/activate/:targetId")
	jsonActivateRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/json/close/:targetId")
	jsonCloseRoute: RouteHandler<{ sessionId: string }> = async (req, params) => {
		return this.#callSession(params.sessionId, req);
	};

	@GET("/v1/devtools/browser/:sessionId/page/:pageId")
	pageWebSocketRoute: RouteHandler<{ sessionId: string }> = async (
		req,
		params
	) => {
		return this.#callSession(params.sessionId, req);
	};
}

export default class BrowserBinding extends WorkerEntrypoint<Env> {
	fetch(request: Request): Promise<Response> {
		return new BrowserRenderingRouter(this.env).fetch(request);
	}

	async quickAction(action: string, options: unknown) {
		if (!isQuickActionName(action)) {
			throw new Error(`Invalid quick action: ${action}`);
		}
		if (options === null || options === undefined) {
			throw new TypeError(
				`Cannot read properties of ${options} (reading 'url')`
			);
		}
		if ((options as { browser?: unknown }).browser === "kitesurf") {
			throw new Error(
				'The "kitesurf" browser is not supported in local development. Remove the `browser` option to use the local browser.'
			);
		}
		return this.env[SharedBindings.MAYBE_SERVICE_LOOPBACK].fetch(
			"http://localhost/browser/quick-action",
			{ method: "POST", body: JSON.stringify({ action, options }) }
		);
	}
}
