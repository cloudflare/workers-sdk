import assert from "node:assert";
import { createCfAuth } from "@cloudflare/workers-auth/cf";
import { createLogger as createViteLogger } from "vite";
import { test, vi } from "vitest";
import { createAuth, createLogger, getRemoteBindingsAuth } from "../auth";
import { PluginContext } from "../context";
import type { AuthContext } from "@cloudflare/workers-auth/cf";
import type { Logger } from "@cloudflare/workers-utils";

const mocks = vi.hoisted(() => ({
	authContext: undefined as AuthContext | undefined,
	cfAuth: {
		setProfile: vi.fn(),
		getActiveProfile: vi.fn().mockReturnValue("cf-profile"),
		requireAuth: vi.fn().mockResolvedValue("cf-account-id"),
		requireApiToken: vi.fn().mockReturnValue({ apiToken: "cf-token" }),
	},
	inputPrompt: vi.fn(),
	resolveProfile: vi.fn().mockReturnValue("cf-profile"),
}));

vi.mock("@cloudflare/cli-shared-helpers/interactive", () => ({
	inputPrompt: mocks.inputPrompt,
}));

vi.mock("@cloudflare/workers-auth/cf", () => ({
	createCfAuth: vi.fn((context: AuthContext) => {
		mocks.authContext = context;
		return mocks.cfAuth;
	}),
	createCfProfileStore: () => ({ resolve: mocks.resolveProfile }),
}));

vi.mock("@cloudflare/workers-utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/workers-utils")>()),
	isNonInteractiveOrCI: () => false,
}));

test("plugin contexts share auth until the Vite project is disposed", async ({
	expect,
}) => {
	vi.mocked(createCfAuth).mockClear();
	const sharedContext = {
		restartingDevServerCount: 0,
		tunnelHostnames: new Set<string>(),
	};
	const firstContext = new PluginContext(sharedContext);
	const restartedContext = new PluginContext(sharedContext);
	const logger = createLogger(createViteLogger("silent"));

	expect(firstContext.getCloudflareAuth("/project", logger)).toBe(
		restartedContext.getCloudflareAuth("/project", logger)
	);
	expect(createCfAuth).toHaveBeenCalledOnce();

	await firstContext.disposeMiniflare();
	restartedContext.getCloudflareAuth("/project", logger);
	expect(createCfAuth).toHaveBeenCalledTimes(2);
});

test("plugin contexts create new auth when CLOUDFLARE_API_TOKEN changes", ({
	expect,
	onTestFinished,
}) => {
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	vi.mocked(createCfAuth).mockClear();
	const context = new PluginContext({
		restartingDevServerCount: 0,
		tunnelHostnames: new Set<string>(),
	});
	const logger = createLogger(createViteLogger("silent"));
	vi.stubEnv("CLOUDFLARE_API_TOKEN", "first-token");
	context.getCloudflareAuth("/project", logger);
	// The same token reuses the auth
	context.getCloudflareAuth("/project", logger);
	expect(createCfAuth).toHaveBeenCalledOnce();

	// The token changes, such as when Vite restarts after an edit to a `.env`
	// file, so the new auth selects an account the new token can reach
	vi.stubEnv("CLOUDFLARE_API_TOKEN", "second-token");
	context.getCloudflareAuth("/project", logger);
	expect(createCfAuth).toHaveBeenCalledTimes(2);
});

test("remote bindings auth uses the cf profile for the project", async ({
	expect,
}) => {
	const logger = createLogger(createViteLogger("silent"));
	const getAuth = () => createAuth("/project", logger);
	const getRemoteAuth = (
		options: Partial<Parameters<typeof getRemoteBindingsAuth>[0]> = {}
	) =>
		getRemoteBindingsAuth({
			profileDir: "/project",
			accountId: "account-id",
			complianceRegion: undefined,
			getAuth,
			...options,
		});
	const auth = getRemoteAuth();
	assert(typeof auth.hook === "function");

	await expect(auth.hook()).resolves.toEqual({
		accountId: "cf-account-id",
		apiToken: { apiToken: "cf-token" },
	});
	expect(mocks.resolveProfile).toHaveBeenCalledWith({ cwd: "/project" });
	expect(mocks.cfAuth.setProfile).toHaveBeenCalledWith("cf-profile");
	expect(mocks.cfAuth.requireAuth).toHaveBeenCalledWith({
		account_id: "account-id",
	});
	// The key identifies the credentials, so a rebuilt hook keeps the session
	expect(getRemoteAuth().key).toBe(auth.key);
	expect(getRemoteAuth({ accountId: "other-account" }).key).not.toBe(auth.key);
	expect(getRemoteAuth({ complianceRegion: "fedramp_high" }).key).not.toBe(
		auth.key
	);
});

test("remote bindings auth authenticates in the configured compliance region", async ({
	expect,
}) => {
	const logger = createLogger(createViteLogger("silent"));
	const auth = getRemoteBindingsAuth({
		profileDir: "/project",
		accountId: undefined,
		complianceRegion: "fedramp_high",
		getAuth: () => createAuth("/project", logger),
	});
	assert(typeof auth.hook === "function");

	await auth.hook();

	expect(mocks.cfAuth.requireAuth).toHaveBeenLastCalledWith({
		compliance_region: "fedramp_high",
	});
});

test("account selection explains how to configure the account", async ({
	expect,
}) => {
	mocks.inputPrompt.mockResolvedValueOnce("selected-account");
	const logger: Logger = {
		debug: vi.fn(),
		log: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
	createAuth("/project", logger);
	assert(mocks.authContext !== undefined);

	await expect(
		mocks.authContext.select("Select an account", {
			choices: [{ title: "Account", value: "selected-account" }],
		})
	).resolves.toBe("selected-account");
	expect(logger.info).toHaveBeenCalledWith(
		'To use this account automatically in future, configure accountId in cloudflare.config.ts:\n\n  accountId: "selected-account",\n\nAlternatively, set the `CLOUDFLARE_ACCOUNT_ID` environment variable.'
	);
});
