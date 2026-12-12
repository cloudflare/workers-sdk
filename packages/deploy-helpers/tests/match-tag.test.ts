import { COMPLIANCE_REGION_CONFIG_UNKNOWN } from "@cloudflare/workers-utils";
import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { verifyWorkerMatchesCITag } from "../src/deploy/helpers/match-tag";
import { preUploadApiChecks } from "../src/deploy/helpers/validate-worker-props";
import { fetchResult } from "../src/shared/context";
import type { DeployProps } from "../src/shared/types";

vi.mock("../src/shared/context", () => ({
	fetchResult: vi.fn(),
	logger: {
		debug: vi.fn(),
		warn: vi.fn(),
	},
}));

describe("verifyWorkerMatchesCITag", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "some-account-id");
		vi.stubEnv("WRANGLER_CI_MATCH_TAG", "expected-tag");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("uses userConfigPath instead of generated json configPath on tag mismatch", async ({
		expect,
	}) => {
		vi.mocked(fetchResult).mockResolvedValue({
			default_environment: { script: { tag: "other-tag" } },
		});

		await expect(
			verifyWorkerMatchesCITag(
				COMPLIANCE_REGION_CONFIG_UNKNOWN,
				"some-account-id",
				"oxc-rs",
				"/project/.cloudflare/output/v1/workers/default/worker.config.json",
				"/project/cloudflare.config.ts"
			)
		).rejects.toThrow(
			"The name in your cloudflare.config.ts file (oxc-rs) must match the name of your Worker. Please update the name field in your cloudflare.config.ts file."
		);
	});

	it("uses userConfigPath when the Worker is not found", async ({ expect }) => {
		vi.mocked(fetchResult).mockResolvedValue({
			default_environment: { script: null },
		});

		await expect(
			verifyWorkerMatchesCITag(
				COMPLIANCE_REGION_CONFIG_UNKNOWN,
				"some-account-id",
				"oxc-rs",
				"/project/.cloudflare/output/v1/workers/default/worker.config.json",
				"/project/cloudflare.config.ts"
			)
		).rejects.toThrow(
			'The Worker "oxc-rs" was not found in your account. Check that the name in your cloudflare.config.ts file is correct and that the Worker exists in this account.'
		);
	});

	it("uses userConfigPath on account_id mismatch", async ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "expected-account-id");

		await expect(
			verifyWorkerMatchesCITag(
				COMPLIANCE_REGION_CONFIG_UNKNOWN,
				"some-account-id",
				"oxc-rs",
				"/project/dist/server/wrangler.json",
				"/project/wrangler.toml"
			)
		).rejects.toThrow(
			'The `account_id` in your wrangler.toml file must match the `account_id` for this account. Please update your wrangler.toml file with `account_id = "expected-account-id"\n`'
		);
	});

	it("passes config.userConfigPath from preUploadApiChecks", async ({
		expect,
	}) => {
		vi.mocked(fetchResult).mockResolvedValue({
			default_environment: { script: { tag: "other-tag" } },
		});

		const props = {
			command: "deploy",
			name: "oxc-rs",
			accountId: "some-account-id",
			dryRun: false,
		} as DeployProps;

		const config = {
			...defaultWranglerConfig,
			configPath:
				"/project/.cloudflare/output/v1/workers/default/worker.config.json",
			userConfigPath: "/project/cloudflare.config.ts",
		};

		await expect(
			preUploadApiChecks(
				props,
				config,
				(queueName) => `cf queues create ${queueName}`
			)
		).rejects.toThrow(
			"The name in your cloudflare.config.ts file (oxc-rs) must match the name of your Worker. Please update the name field in your cloudflare.config.ts file."
		);
	});
});
