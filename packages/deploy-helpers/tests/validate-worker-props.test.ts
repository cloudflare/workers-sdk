import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import { beforeEach, describe, it, vi } from "vitest";
import { validateWorkerProps } from "../src/deploy/helpers/validate-worker-props";
import { logger } from "../src/shared/context";
import type { SharedDeployVersionsProps } from "../src/shared/types";

vi.mock("../src/shared/context", () => ({
	logger: { warn: vi.fn() },
}));

describe("validateWorkerProps client names", () => {
	beforeEach(() => vi.clearAllMocks());

	const props = {
		entry: {
			file: "index.js",
			format: "modules",
			moduleRoot: ".",
			projectRoot: ".",
			configPath: undefined,
			exports: [],
		},
		name: "worker",
		compatibilityDate: "2026-11-03",
		compatibilityFlags: [],
		assetsDir: undefined,
		main: "index.js",
		keepVars: false,
		isWorkersSite: false,
		dryRun: true,
		env: undefined,
		outfile: undefined,
		tag: undefined,
		message: undefined,
		secretsFile: undefined,
		cliVars: {},
		experimentalAutoCreate: false,
		accountId: undefined,
		sendMetrics: false,
		resourcesProvision: false,
		skipProvisioningConfigWriteback: false,
		strict: false,
		containers: {
			source: [{ name: "legacy", class_name: "Legacy", image: "legacy:local" }],
			standard: { normalized: [], builtImages: [] },
			durableObjects: { builtImages: [] },
		},
	} satisfies SharedDeployVersionsProps;

	it.for(["deploy", "versions upload"] as const)(
		"uses the client-supplied command for %s",
		(command, { expect }) => {
			const commandProps =
				command === "deploy"
					? {
							...props,
							command,
							legacyAssetPaths: undefined,
							triggers: undefined,
							routes: [],
							logpush: undefined,
							dispatchNamespace: undefined,
							oldAssetTtl: undefined,
							containersRollout: undefined,
						}
					: { ...props, command, previewAlias: undefined };

			validateWorkerProps(commandProps, defaultWranglerConfig, `cf ${command}`);

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining(
					`\`cf ${command}\` detected deprecated scheduling in your configuration:`
				)
			);
			expect(logger.warn).not.toHaveBeenCalledWith(
				expect.stringMatching(/wrangler/i)
			);
		}
	);

	it("names the client's field in the workers.dev email error", ({
		expect,
	}) => {
		expect(() =>
			validateWorkerProps(
				{
					...props,
					command: "deploy",
					legacyAssetPaths: undefined,
					triggers: undefined,
					routes: ["example.com/*"],
					logpush: undefined,
					dispatchNamespace: undefined,
					oldAssetTtl: undefined,
					containersRollout: undefined,
				},
				{ ...defaultWranglerConfig, workers_dev: { email: true } },
				"cf deploy",
				"workersDev"
			)
		).toThrow('set "workersDev.url" to true');
	});
});
