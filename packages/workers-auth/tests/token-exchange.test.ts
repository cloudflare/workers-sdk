import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import { clearAccessCaches } from "../src/access";
import {
	describeNetworkErrorCode,
	describeNetworkErrorDetail,
} from "../src/auth-fetch";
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

/** The auth domain is not behind Cloudflare Access. */
function mockAccessProbe() {
	return http.get("https://dash.cloudflare.com/", () =>
		HttpResponse.text("", { status: 200 })
	);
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
				`[Error: Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).]`
			),
		]);
		await vi.advanceTimersByTimeAsync(30_000);
		await assertions;
	});
});

describe("refreshing an expired token", () => {
	it("treats a timeout while reading the response body as an unreachable server, not a rejected refresh token", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			// The headers arrive, then the request timeout fires while the body
			// is still being read.
			http.post(
				"https://dash.cloudflare.com/oauth2/token",
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
								controller.error(
									new DOMException("The operation timed out.", "TimeoutError")
								);
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "still-valid-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
			// Non-interactive, so a "rejected" refresh reports instead of
			// starting a browser login.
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
		} satisfies OAuthFlowContext;

		await expect(
			createOAuthFlow(ctx).loginOrRefreshIfRequired({
				complianceConfig: {},
				scopes: ["account:read"],
			})
		).resolves.toEqual({
			loggedIn: false,
			reason: "token-refresh-unreachable",
		});
	});

	it("returns undefined by default and throws ErrorAuthServerUnreachable when throwOnUnreachable is set", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.error()
			)
		);

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "still-valid-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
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
		} satisfies OAuthFlowContext;

		const flow = createOAuthFlow(ctx);

		// Default preserves backwards compatibility for Wrangler.
		await expect(flow.getOAuthTokenFromLocalState()).resolves.toBeUndefined();

		// Opt-in surfaces ErrorAuthServerUnreachable with its cause preserved.
		const error = await flow
			.getOAuthTokenFromLocalState({ throwOnUnreachable: true })
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).message).toContain(
			"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token"
		);
		expect((error as Error).cause).toBeInstanceOf(Error);
		// Stored credentials must remain untouched.
		expect(stored?.refresh_token).toBe("still-valid-refresh");
	});

	it("still returns undefined when throwOnUnreachable is set and the server rejects the refresh token", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.json({ error: "invalid_grant" }, { status: 400 })
			)
		);

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "revoked-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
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
		} satisfies OAuthFlowContext;

		await expect(
			createOAuthFlow(ctx).getOAuthTokenFromLocalState({
				throwOnUnreachable: true,
			})
		).resolves.toBeUndefined();
	});

	it("wraps a body-read TimeoutError in ErrorAuthServerUnreachable when throwOnUnreachable is set", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post(
				"https://dash.cloudflare.com/oauth2/token",
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
								controller.error(
									new DOMException("The operation timed out.", "TimeoutError")
								);
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "still-valid-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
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
		} satisfies OAuthFlowContext;

		const error = await createOAuthFlow(ctx)
			.getOAuthTokenFromLocalState({ throwOnUnreachable: true })
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).message).toContain("(timed out after 30 seconds)");
		expect((error as Error).cause).toBeInstanceOf(Error);
	});

	it("wraps a mid-body socket disconnect in ErrorAuthServerUnreachable when throwOnUnreachable is set", async ({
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

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "still-valid-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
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
		} satisfies OAuthFlowContext;

		const error = await createOAuthFlow(ctx)
			.getOAuthTokenFromLocalState({ throwOnUnreachable: true })
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).message).toContain("(UND_ERR_SOCKET)");
		expect((error as Error).cause).toBe(socketError);
	});

	it("wraps an HTTP error response whose body times out in ErrorAuthServerUnreachable", async ({
		expect,
	}) => {
		msw.use(
			mockAccessProbe(),
			http.post(
				"https://dash.cloudflare.com/oauth2/token",
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.error(
									new DOMException("The operation timed out.", "TimeoutError")
								);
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

		let stored: UserAuthConfig | undefined = {
			oauth_token: "expired-access",
			expiration_time: "2000-01-01T00:00:00.000Z",
			refresh_token: "still-valid-refresh",
			scopes: ["account:read"],
		};
		const ctx = {
			logger,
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
		} satisfies OAuthFlowContext;

		const error = await createOAuthFlow(ctx)
			.getOAuthTokenFromLocalState({ throwOnUnreachable: true })
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).message).toContain("(timed out after 30 seconds)");
	});
});

describe("logout when revocation fails", () => {
	function createLogoutHarness() {
		let stored: UserAuthConfig | undefined = {
			oauth_token: "access-token",
			expiration_time: "2099-01-01T00:00:00.000Z",
			refresh_token: "refresh-token",
			scopes: ["account:read"],
		};
		const warnings: string[] = [];
		const logs: string[] = [];
		const purged = vi.fn();
		const ctx: OAuthFlowContext = {
			logger: {
				debug: () => {},
				info: () => {},
				log: (...args: unknown[]) => logs.push(args.join(" ")),
				warn: (...args: unknown[]) => warnings.push(args.join(" ")),
				error: () => {},
			},
			isNonInteractiveOrCI: () => true,
			openInBrowser: async () => {},
			hasEnvCredentials: () => false,
			purgeOnLoginOrLogout: purged,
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
					stored = config;
				},
				clear: () => {
					const had = stored !== undefined;
					stored = undefined;
					return had;
				},
				path: () => "<in-memory>",
			}),
			allowGlobalAuthKey: true,
			temporary: undefined,
		};
		return {
			flow: createOAuthFlow(ctx),
			warnings,
			logs,
			purged,
			stored: () => stored,
		};
	}

	it("warns and still removes local credentials when revoke fails at the network layer", async ({
		expect,
	}) => {
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", () =>
				HttpResponse.error()
			)
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(
			"Could not reach https://dash.cloudflare.com/oauth2/revoke to revoke your OAuth token"
		);
		expect(warnings[0]).toContain("Removed local credentials");
		expect(logs).toEqual([]);
	});

	it("warns and still removes local credentials when revoke times out", async ({
		expect,
	}) => {
		useFakeTimeoutSignals();
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", async () => {
				await delay("infinite");
				return HttpResponse.text("");
			})
		);
		const { flow, warnings, purged, stored } = createLogoutHarness();

		const pending = flow.logout();
		await vi.advanceTimersByTimeAsync(10_000);
		await pending;

		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("(timed out after 10 seconds)");
		expect(warnings[0]).toContain("Removed local credentials");
	});

	it("warns and still removes local credentials when revoke returns a non-OK HTTP status", async ({
		expect,
	}) => {
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", () =>
				HttpResponse.text("unavailable", {
					status: 503,
					statusText: "Service Unavailable",
				})
			)
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("(HTTP 503 Service Unavailable)");
		expect(warnings[0]).toContain("Removed local credentials");
		expect(logs).toEqual([]);
	});

	it("uses the HTTP status even if the revoke response body fails after headers arrive", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"https://dash.cloudflare.com/oauth2/revoke",
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.error(
									new DOMException("The operation timed out.", "TimeoutError")
								);
							},
						}),
						{
							status: 503,
							statusText: "Service Unavailable",
						}
					)
			)
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("(HTTP 503 Service Unavailable)");
		expect(warnings[0]).not.toContain("Could not reach");
		expect(logs).toEqual([]);
	});
});

describe("network error formatting helpers", () => {
	it("extracts nested TLS and dual-stack error codes and details", ({
		expect,
	}) => {
		const tlsError = new TypeError("fetch failed", {
			cause: Object.assign(
				new Error("unable to get local issuer certificate"),
				{ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }
			),
		});
		expect(describeNetworkErrorCode(tlsError, 30_000)).toBe(
			" (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)"
		);
		expect(describeNetworkErrorDetail(tlsError, 10_000)).toBe(
			" (unable to get local issuer certificate, UNABLE_TO_GET_ISSUER_CERT_LOCALLY)"
		);

		const dualStackError = new TypeError("fetch failed", {
			cause: new AggregateError([
				Object.assign(new Error("connect ECONNREFUSED ::1:443"), {
					code: "ECONNREFUSED",
				}),
				Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
					code: "ECONNREFUSED",
				}),
			]),
		});
		expect(describeNetworkErrorCode(dualStackError, 30_000)).toBe(
			" (ECONNREFUSED)"
		);
		expect(describeNetworkErrorDetail(dualStackError, 10_000)).toBe(
			" (connect ECONNREFUSED ::1:443, connect ECONNREFUSED 127.0.0.1:443)"
		);
	});
});
