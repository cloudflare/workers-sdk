import { describe, it, vi } from "vitest";
import { createRemoteBindingsAuth } from "./auth";

function createTestAuth() {
	return {
		requireAuth: vi.fn().mockResolvedValue("resolved-account"),
		requireApiToken: vi.fn().mockReturnValue({ apiToken: "token" }),
	};
}

const defaults = {
	profileDir: "/project",
	profile: "default",
	accountId: "account-id",
} as const;

describe("createRemoteBindingsAuth", () => {
	it("resolves credentials with the configured account and the session's region, only when needed", async ({
		expect,
	}) => {
		const auth = createTestAuth();
		const getAuth = vi.fn(() => auth);
		const { hook } = createRemoteBindingsAuth({ ...defaults, getAuth });
		expect(getAuth).not.toHaveBeenCalled();

		await expect(hook({ complianceRegion: "fedramp_high" })).resolves.toEqual({
			accountId: "resolved-account",
			apiToken: { apiToken: "token" },
		});
		expect(auth.requireAuth).toHaveBeenCalledWith({
			account_id: "account-id",
			compliance_region: "fedramp_high",
		});
	});

	it("leaves out an unset account and region", async ({ expect }) => {
		const auth = createTestAuth();
		const { hook } = createRemoteBindingsAuth({
			...defaults,
			accountId: undefined,
			getAuth: () => auth,
		});

		await hook({ complianceRegion: undefined });

		expect(auth.requireAuth).toHaveBeenCalledWith({});
	});

	it.for([
		{ name: "profileDir", overrides: { profileDir: "/other-project" } },
		{ name: "profile", overrides: { profile: "work" } },
		{ name: "accountId", overrides: { accountId: "other-account" } },
	] as const)("changes its key with $name", ({ overrides }, { expect }) => {
		const getKey = (options: Partial<typeof overrides> = {}) =>
			createRemoteBindingsAuth({
				...defaults,
				...options,
				getAuth: createTestAuth,
			}).key;

		expect(getKey()).toBe(getKey());
		expect(getKey(overrides)).not.toBe(getKey());
	});

	it.for(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"])(
		"changes its key with %s",
		(variable, { expect, onTestFinished }) => {
			onTestFinished(() => {
				vi.unstubAllEnvs();
			});
			const getKey = () =>
				createRemoteBindingsAuth({ ...defaults, getAuth: createTestAuth }).key;
			vi.stubEnv(variable, "first-value");
			const firstKey = getKey();

			vi.stubEnv(variable, "second-value");

			expect(getKey()).not.toBe(firstKey);
			expect(getKey()).not.toContain("second-value");
		}
	);

	// The region isn't part of the key: the hook gets it on each call, and
	// `maybeStartOrUpdateRemoteProxySession` restarts the session when it changes
	it("keeps its key when CLOUDFLARE_COMPLIANCE_REGION changes", ({
		expect,
		onTestFinished,
	}) => {
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const getKey = () =>
			createRemoteBindingsAuth({ ...defaults, getAuth: createTestAuth }).key;
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "public");
		const firstKey = getKey();

		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp_high");

		expect(getKey()).toBe(firstKey);
	});
});
