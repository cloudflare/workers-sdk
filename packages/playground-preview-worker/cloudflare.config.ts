import { bindings, defineConfig, triggers } from "cf/config";

const name = "playground-preview-worker";
const hostname = "playground.devprod.cloudflare.dev";
const previewZone = "cloudflarepreviews.com";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name,
		entrypoint: "./src/index.ts",
		compatibilityDate: "2023-08-17",
		// The Vite module runner uses Durable Object RPC at this compatibility date.
		compatibilityFlags: ["rpc"],
		workersDev: false,
		previewUrls: false,
		observability: { enabled: true },
		triggers: [
			triggers.fetch({ pattern: `${hostname}/*`, zone: hostname }),
			triggers.fetch({ pattern: `*.${previewZone}/*`, zone: previewZone }),
		],
		assets: {
			htmlHandling: "none",
			// Preview hostnames must go through the Worker, even for matching files.
			runWorkerFirst: true,
		},
		exports: {
			UserSession: { type: "durable-object", storage: "legacy-kv" },
		},
		env: {
			ASSETS: bindings.assets(),
			UserSession: bindings.durableObject({
				worker: name,
				exportName: "UserSession",
			}),
			CF_VERSION_METADATA: bindings.versionMetadata(),
		},
	},
});
