import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import { clearAccessCaches } from "../src/access";
import { ErrorAuthServerUnreachable } from "../src/errors";
import { createOAuthFlow } from "../src/flow";
import { fetchAuthToken } from "../src/token-exchange";
import type { UserAuthConfig } from "../src/config-file/auth";
import type { OAuthFlowContext } from "../src/context";

const msw = setupServer();

beforeAll(() => msw.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
	msw.resetHandlers();
	clearAccessCaches();
	vi.useRealTimers();
	vi.restoreAllMocks();
});
afterAll(() => msw.close());

const logger = {
	debug: () => {},
	info: () => {},
	log: () => {},
	warn: () => {},
	error: () => {},
};

/**
 * Drive `AbortSignal.timeout` from Vitest's fake timers, so a test can jump
 * past the token request timeout instead of waiting for it.
 */
function useFakeTimeoutSignals() {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		const controller = new AbortController();
		setTimeout(
			() =>
				controller.abort(
					new DOMException("The operation timed out.", "TimeoutError")
				),
			ms
		);
		return controller.signal;
	});
}

/**
 * Resolve a typed latch once `Response.prototype.text()` is invoked for `url`,
 * proving headers arrived and execution entered the body-read phase before the
 * test advances fake timers.
 */
function watchBodyReadStart(url: string) {
	const started = Promise.withResolvers<void>();
	const originalText = Response.prototype.text;
	const spy = vi.spyOn(Response.prototype, "text").mockImplementation(function (
		this: Response
	) {
		if (this.url === url) {
			started.resolve();
		}
		return originalText.call(this);
	});
	return { promise: started.promise, spy };
}

/** The auth domain is not behind Cloudflare Access. */
function mockAccessProbe() {
	return http.get("https://dash.cloudflare.com/", () =>
		HttpResponse.text("", { status: 200 })
	);
}

/** Build an in-memory OAuth flow pre-populated with an expired access token. */
function createExpiredTokenFlow(
	refreshToken = "still-valid-refresh",
	options?: { writeError?: Error }
) {
	let stored: UserAuthConfig | undefined = {
		oauth_token: "expired-access",
		expiration_time: "2000-01-01T00:00:00.000Z",
		refresh_token: refreshToken,
		scopes: ["account:read"],
	};
	const ctx: OAuthFlowContext = {
		logger,
		// Non-interactive, so a "rejected" refresh reports instead of starting a
		// browser login.
		isNonInteractiveOrCI: () => true,
		openInBrowser: async () => {},
		hasEnvCredentials: () => false,
		clientId: "test-client-id",
		consent: {
			granted: { url: "https://example.com/granted" },
			denied: { url: "https://example.com/denied", error: "denied" },
		},
		cliDisplayName: "TestCLI",
		deviceLoginCommand: "testcli auth login --device",
		redirectUri: "http://localhost:9999/oauth/callback",
		storageFactory: () => ({
			read: () => stored,
			write: (config: UserAuthConfig) => {
				if (options?.writeError) {
					throw options.writeError;
				}
				stored = config;
			},
			clear: () => {
				stored = undefined;
				return true;
			},
			path: () => "<in-memory>",
		}),
		allowGlobalAuthKey: true,
		temporary: undefined,
	};
	return {
		flow: createOAuthFlow(ctx),
		stored: () => stored,
	};
}

describe("fetchAuthToken", () => {
	it("gives up on a token endpoint that never responds", async ({ expect }) => {
		useFakeTimeoutSignals();
		msw.use(
			mockAccessProbe(),
			// A stalled proxy tunnel: the request is accepted but never answered.
			http.post("https://dash.cloudflare.com/oauth2/token", async () => {
				await delay("infinite");
				return HttpResponse.json({});
			})
		);

		const result = fetchAuthToken(
			new URLSearchParams({ grant_type: "authorization_code" }),
			logger,
			() => false,
			"TestCLI"
		);
		// Attach the handlers before the rejection happens.
		const assertions = Promise.all([
			expect(result).rejects.toBeInstanceOf(ErrorAuthServerUnreachable),
			expect(result).rejects.toThrowErrorMatchingInlineSnapshot(
				`[ErrorAuthServerUnreachable: Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).]`
			),
		]);
		await vi.advanceTimersByTimeAsync(30_000);
		await assertions;
	});
});

describe("refreshing an expired token", () => {
	it("treats a stalled response body timeout as an unreachable server and preserves the error", async ({
		expect,
	}) => {
		useFakeTimeoutSignals();
		const tokenUrl = "https://dash.cloudflare.com/oauth2/token";
		const bodyRead = watchBodyReadStart(tokenUrl);
		msw.use(
			mockAccessProbe(),
			// Headers arrive immediately, then the body stalls until the 30s deadline.
			http.post(
				tokenUrl,
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		const { flow } = createExpiredTokenFlow();
		let settled = false;
		const pending = flow
			.loginOrRefreshIfRequired({
				complianceConfig: {},
				scopes: ["account:read"],
			})
			.finally(() => {
				settled = true;
			});
		await bodyRead.promise;
		expect(bodyRead.spy).toHaveBeenCalled();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(30_000);
		const result = await pending;

		expect(result).toMatchObject({
			loggedIn: false,
			reason: "token-refresh-unreachable",
		});
		expect(
			!result.loggedIn && result.reason === "token-refresh-unreachable"
				? result.error
				: undefined
		).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect(
			!result.loggedIn && result.reason === "token-refresh-unreachable"
				? result.error?.message
				: undefined
		).toContain("(timed out after 30 seconds)");
	});

	it("throws ErrorAuthServerUnreachable from getOAuthTokenFromLocalState without touching stored credentials", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.error()
			)
		);

		const { flow, stored } = createExpiredTokenFlow();

		const error = await flow
			.getOAuthTokenFromLocalState()
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).name).toBe("ErrorAuthServerUnreachable");
		expect((error as Error).message).toContain(
			"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token"
		);
		expect((error as Error).cause).toBeInstanceOf(Error);
		// Stored credentials must remain untouched.
		expect(stored()?.refresh_token).toBe("still-valid-refresh");
	});

	it("returns undefined when the server rejects the refresh token", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.json({ error: "invalid_grant" }, { status: 400 })
			)
		);

		const { flow } = createExpiredTokenFlow("revoked-refresh");

		await expect(flow.getOAuthTokenFromLocalState()).resolves.toBeUndefined();
	});

	it("returns undefined when saving a refreshed token fails", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.json({
					access_token: "fresh-access",
					refresh_token: "fresh-refresh",
					expires_in: 3600,
					scope: "account:read",
				})
			)
		);

		const { flow } = createExpiredTokenFlow("still-valid-refresh", {
			writeError: new Error("EACCES: permission denied"),
		});

		await expect(flow.getOAuthTokenFromLocalState()).resolves.toBeUndefined();
	});

	it("wraps a stalled body-read timeout in ErrorAuthServerUnreachable", async ({
		expect,
	}) => {
		useFakeTimeoutSignals();
		const tokenUrl = "https://dash.cloudflare.com/oauth2/token";
		const bodyRead = watchBodyReadStart(tokenUrl);
		msw.use(
			mockAccessProbe(),
			http.post(
				tokenUrl,
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		const { flow } = createExpiredTokenFlow();
		let settled = false;
		const pending = flow.getOAuthTokenFromLocalState().finally(() => {
			settled = true;
		});
		const assertions = Promise.all([
			expect(pending).rejects.toBeInstanceOf(ErrorAuthServerUnreachable),
			expect(pending).rejects.toThrow("(timed out after 30 seconds)"),
		]);
		await bodyRead.promise;
		expect(bodyRead.spy).toHaveBeenCalled();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(30_000);
		await assertions;
	});

	it("wraps a mid-body socket disconnect in ErrorAuthServerUnreachable", async ({
		expect,
	}) => {
		const socketError = new TypeError("terminated", {
			cause: Object.assign(new Error("other side closed"), {
				code: "UND_ERR_SOCKET",
			}),
		});
		msw.use(
			mockAccessProbe(),
			http.post(
				"https://dash.cloudflare.com/oauth2/token",
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
								controller.error(socketError);
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		const { flow } = createExpiredTokenFlow();
		const error = await flow
			.getOAuthTokenFromLocalState()
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).message).toContain("(UND_ERR_SOCKET)");
		expect((error as Error).cause).toBe(socketError);
	});

	it("wraps an HTTP error response whose body stalls past the timeout in ErrorAuthServerUnreachable", async ({
		expect,
	}) => {
		useFakeTimeoutSignals();
		const tokenUrl = "https://dash.cloudflare.com/oauth2/token";
		const bodyRead = watchBodyReadStart(tokenUrl);
		msw.use(
			mockAccessProbe(),
			http.post(
				tokenUrl,
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
								// Keep the 502 error body stream open until the request deadline.
							},
						}),
						{
							status: 502,
							statusText: "Bad Gateway",
							headers: { "Content-Type": "application/json" },
						}
					)
			)
		);

		const { flow } = createExpiredTokenFlow();
		let settled = false;
		const pending = flow.getOAuthTokenFromLocalState().finally(() => {
			settled = true;
		});
		const assertions = Promise.all([
			expect(pending).rejects.toBeInstanceOf(ErrorAuthServerUnreachable),
			expect(pending).rejects.toThrow("(timed out after 30 seconds)"),
		]);
		await bodyRead.promise;
		expect(bodyRead.spy).toHaveBeenCalled();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(30_000);
		await assertions;
	});
});
