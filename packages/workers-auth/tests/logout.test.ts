import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import { clearAccessCaches } from "../src/access";
import { createOAuthFlow } from "../src/flow";
import type { UserAuthConfig } from "../src/config-file/auth";
import type { OAuthFlowContext } from "../src/context";

const msw = setupServer();

beforeAll(() => msw.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
	msw.resetHandlers();
	clearAccessCaches();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	vi.restoreAllMocks();
});
afterAll(() => msw.close());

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

function createLogoutHarness(options?: { clearError?: Error }) {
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
				if (options?.clearError) {
					throw options.clearError;
				}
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

describe("logout when revocation fails", () => {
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

	it("uses the HTTP status without blocking when the revoke response body stalls after headers arrive", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"https://dash.cloudflare.com/oauth2/revoke",
				() =>
					new HttpResponse(
						new ReadableStream({
							start() {
								// Keep the body open forever; logout should not wait on or buffer it.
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

	it("does not falsely claim credentials were removed if storage.clear() throws", async ({
		expect,
	}) => {
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", () =>
				HttpResponse.error()
			)
		);
		const clearError = Object.assign(new Error("EPERM: permission denied"), {
			code: "EPERM",
		});
		const { flow, warnings, logs, purged, stored } = createLogoutHarness({
			clearError,
		});

		await expect(flow.logout()).rejects.toBe(clearError);

		expect(stored()).toBeDefined();
		expect(purged).not.toHaveBeenCalled();
		expect(warnings).toEqual([]);
		expect(logs).toEqual([]);
	});

	it("attaches WRANGLER_CF_AUTHORIZATION_TOKEN on revoke without probing Access", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_CF_AUTHORIZATION_TOKEN", "test-access-cookie");
		let receivedCookie: string | null = null;
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", ({ request }) => {
				receivedCookie = request.headers.get("cookie");
				return HttpResponse.text("", { status: 200 });
			})
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(receivedCookie).toBe("CF_Authorization=test-access-cookie");
		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toEqual([]);
		expect(logs).toEqual(["Successfully logged out."]);
	});

	it("attaches Access service-token headers when revoking against a custom Access-protected auth domain", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_AUTH_DOMAIN", "dash.staging.cloudflare.com");
		vi.stubEnv("CLOUDFLARE_ACCESS_CLIENT_ID", "test-client-id.access");
		vi.stubEnv("CLOUDFLARE_ACCESS_CLIENT_SECRET", "test-client-secret");
		let receivedClientId: string | null = null;
		let receivedClientSecret: string | null = null;
		msw.use(
			http.post(
				"https://dash.staging.cloudflare.com/oauth2/revoke",
				({ request }) => {
					receivedClientId = request.headers.get("cf-access-client-id");
					receivedClientSecret = request.headers.get("cf-access-client-secret");
					return HttpResponse.text("", { status: 200 });
				}
			)
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(receivedClientId).toBe("test-client-id.access");
		expect(receivedClientSecret).toBe("test-client-secret");
		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toEqual([]);
		expect(logs).toEqual(["Successfully logged out."]);
	});

	it("does not send Access service-token headers to the default public auth domain", async ({
		expect,
	}) => {
		vi.stubEnv("CLOUDFLARE_ACCESS_CLIENT_ID", "preview-worker-client.access");
		vi.stubEnv("CLOUDFLARE_ACCESS_CLIENT_SECRET", "preview-worker-secret");
		let receivedClientId: string | null = null;
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/revoke", ({ request }) => {
				receivedClientId = request.headers.get("cf-access-client-id");
				return HttpResponse.text("", { status: 200 });
			})
		);
		const { flow, warnings, logs, stored } = createLogoutHarness();

		await flow.logout();

		expect(receivedClientId).toBeNull();
		expect(stored()).toBeUndefined();
		expect(warnings).toEqual([]);
		expect(logs).toEqual(["Successfully logged out."]);
	});

	it("still removes local credentials and warns when Access authentication fails on a custom auth domain", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_AUTH_DOMAIN", "dash.staging.cloudflare.com");
		msw.use(
			http.get("https://dash.staging.cloudflare.com/", () =>
				HttpResponse.text("", {
					status: 302,
					headers: {
						location:
							"https://cloudflare.cloudflareaccess.com/cdn-cgi/access/login",
					},
				})
			)
		);
		const { flow, warnings, logs, purged, stored } = createLogoutHarness();

		await flow.logout();

		expect(stored()).toBeUndefined();
		expect(purged).toHaveBeenCalledOnce();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(
			"Could not revoke your OAuth token at https://dash.staging.cloudflare.com/oauth2/revoke:"
		);
		expect(warnings[0]).toContain("behind Cloudflare Access");
		expect(warnings[0]).toContain("Removed local credentials");
		expect(logs).toEqual([]);
	});
});
