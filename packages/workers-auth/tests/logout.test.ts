import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import { createOAuthFlow } from "../src/flow";
import type { UserAuthConfig } from "../src/config-file/auth";
import type { OAuthFlowContext } from "../src/context";

const msw = setupServer();

beforeAll(() => msw.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
	msw.resetHandlers();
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
});
