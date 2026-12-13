import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject, mergeConfig } from "vitest/config";
import configShared from "../../../vitest.shared";

// Configuration for the "auxiliary" Worker under test.
// Auxiliary Workers can't load their `cloudflare.config.ts` yet, so they're
// configured with Miniflare `WorkerOptions`.
export const auxiliaryWorker = {
	name: "auxiliary-worker",
	modules: true,
	// Built by `global-setup.ts` with `cf build`
	scriptPath:
		"./auxiliary-worker/.cloudflare/output/v1/workers/default/bundle/index.js",
	compatibilityDate: "2025-11-01",
	compatibilityFlags: ["nodejs_compat", "enable_ctx_exports"],
	bindings: {
		NAME: "AuxiliaryWorker",
	},
};

export default mergeConfig(
	configShared,
	defineProject({
		plugins: [
			cloudflareTest({
				config: "./src/cloudflare.config.ts",
				miniflare: {
					workers: [auxiliaryWorker],
				},
				additionalExports: {
					// This entrypoint is wildcard re-exported from a virtual module so we cannot automatically infer it.
					ConfiguredVirtualEntryPoint: "WorkerEntrypoint",
				},
			}),
		],
		test: {
			globalSetup: ["./global-setup.ts"],
			alias: {
				// This alias is used to simulate a virtual module that Vitest and TypeScript can understand,
				// but esbuild (used by the vitest-plugin to guess exports) cannot.
				"@virtual-module": "./virtual.ts",
			},
		},
	})
);
