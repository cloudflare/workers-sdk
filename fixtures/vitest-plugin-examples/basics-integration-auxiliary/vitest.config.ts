import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject, mergeConfig } from "vitest/config";
import configShared from "../../../vitest.shared";

export default mergeConfig(
	configShared,
	defineProject({
		plugins: [
			cloudflareTest({
				miniflare: {
					// Configuration for the test runner Worker
					compatibilityDate: "2024-01-01",
					compatibilityFlags: [
						// This illustrates a Worker that in production only wants v1 of Node.js compatibility.
						// The Vitest pool integration will need to remove this flag since the `MockAgent` requires v2.
						"no_nodejs_compat_v2",
						"nodejs_compat",
						// Required to use `WORKER.scheduled()`. This is an experimental
						// compatibility flag, and cannot be enabled in production.
						"service_binding_extra_handlers",
					],
					serviceBindings: {
						WORKER: "worker-under-test",
					},

					workers: [
						// Configuration for the "auxiliary" Worker under test.
						// Auxiliary Workers can't load their `cloudflare.config.ts` yet, so they're
						// configured with Miniflare `WorkerOptions`.
						{
							name: "worker-under-test",
							modules: true,
							// Built by `global-setup.ts` with `cf build`
							scriptPath:
								"./auxiliary-worker/.cloudflare/output/v1/workers/default/bundle/index.js",
							compatibilityDate: "2024-01-01",
							compatibilityFlags: ["nodejs_compat"],
						},
					],
				},
			}),
		],
		test: {
			globalSetup: ["./global-setup.ts"],
		},
	})
);
