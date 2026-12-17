import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig(({ mode }) => {
	const testing = mode === "testing";
	const name = testing
		? "playground-preview-worker-testing"
		: "playground-preview-worker";
	const hostname = testing
		? "playground-testing.devprod.cloudflare.dev"
		: "playground.devprod.cloudflare.dev";
	const previewZone = testing
		? "devprod.cloudflare.dev"
		: "cloudflarepreviews.com";

	return {
		accountId: "e35fd947284363a46fd7061634477114",
		worker: {
			name,
			entrypoint: "./src/index.ts",
			compatibilityDate: "2023-08-17",
			workersDev: false,
			previewUrls: false,
			observability: { enabled: true },
			triggers: [
				triggers.fetch({
					pattern: `${hostname}/*`,
					zone: testing ? "devprod.cloudflare.dev" : hostname,
				}),
				triggers.fetch({
					pattern: `*.${testing ? hostname : previewZone}/*`,
					zone: previewZone,
				}),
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
				LANDING_HOSTNAME: bindings.text(hostname),
				UserSession: bindings.durableObject({
					worker: name,
					exportName: "UserSession",
				}),
				CF_VERSION_METADATA: bindings.versionMetadata(),
			},
		},
	};
});
