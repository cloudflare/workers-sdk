import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, it, vi } from "vitest";
import { clearAccessCaches } from "../src/access";
import { createOAuthFlow } from "../src/flow";
import type {
	AuthConfigStorage,
	UserAuthConfig,
} from "../src/config-file/auth";
import type { OAuthFlowContext } from "../src/context";

// Regression tests for #17874: a refreshed token that cannot be saved must not
// be lost silently, and must not spend the refresh token still on disk.

const now = new Date("2026-11-12T12:00:00.000Z");
const configPath = "/read-only/.wrangler/config/default.toml";
const expired: UserAuthConfig = {
	oauth_token: "expired-access",
	refresh_token: "RT_A",
	expiration_time: "2000-01-01T00:00:00.000Z",
	scopes: ["account:read"],
};
const msw = setupServer();
const refreshes: string[] = [];

beforeAll(() => msw.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(now);
	refreshes.length = 0;
	msw.use(
		http.get("https://dash.cloudflare.com/", () => HttpResponse.text("")),
		http.post(
			"https://dash.cloudflare.com/oauth2/token",
			async ({ request }) => {
				const body = new URLSearchParams(await request.text());
				refreshes.push(body.get("refresh_token") ?? "");
				return HttpResponse.json({
					access_token: "refreshed-access",
					refresh_token: "RT_B",
					expires_in: 3600,
					scope: "account:read",
				});
			}
		)
	);
});
afterEach(() => {
	msw.resetHandlers();
	clearAccessCaches();
	vi.useRealTimers();
});
afterAll(() => msw.close());

function setup(failWrite: (writes: number) => boolean) {
	let writes = 0;
	const storage: AuthConfigStorage = {
		read: () => expired,
		write() {
			if (failWrite(++writes)) {
				throw new Error(`EACCES: permission denied, open '${configPath}'`);
			}
		},
		clear() {
			throw new Error("Unexpected credential deletion");
		},
		path: () => configPath,
	};
	const errors: string[] = [];
	const ignore = () => {};
	const context: OAuthFlowContext = {
		logger: {
			debug: ignore,
			info: ignore,
			log: ignore,
			warn: ignore,
			error: (...args: unknown[]) => errors.push(args.join(" ")),
		},
		isNonInteractiveOrCI: () => true,
		openInBrowser: async () => {
			throw new Error("Unexpected interactive login");
		},
		hasEnvCredentials: () => false,
		clientId: "test-client-id",
		consent: {
			granted: { url: "https://example.com/granted" },
			denied: { url: "https://example.com/denied", error: "denied" },
		},
		cliDisplayName: "TestCLI",
		deviceLoginCommand: "testcli login --device",
		redirectUri: "http://localhost:8976/oauth/callback",
		storageFactory: () => storage,
		allowGlobalAuthKey: false,
		temporary: undefined,
	};
	return { flow: createOAuthFlow(context), errors };
}

const props = { complianceConfig: {}, scopes: ["account:read"] };

it("does not exchange the refresh token when the credentials cannot be saved", async ({
	expect,
}) => {
	const { flow, errors } = setup(() => true);
	await flow.loginOrRefreshIfRequired(props);
	// The refresh token is single-use: exchanging it with nowhere to store the
	// replacement would leave the user logged out for good.
	expect(refreshes).toEqual([]);
	expect(errors.join("\n")).toContain(configPath);
});

it("reports at error level, with the path and reason, a save that fails after the exchange", async ({
	expect,
}) => {
	// Fail every write once the refresh token has been exchanged.
	const { flow, errors } = setup(() => refreshes.length > 0);
	await flow.loginOrRefreshIfRequired(props);
	expect(refreshes).toEqual(["RT_A"]);
	const logged = errors.join("\n");
	expect(logged).toContain(configPath);
	expect(logged).toContain("EACCES");
});
