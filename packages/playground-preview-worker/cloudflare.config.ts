import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(({ mode }) => {
	const testing = mode === "testing";
	const name = testing
		? "playground-preview-worker-testing"
		: "playground-preview-worker";

	return {
		accountId: "e35fd947284363a46fd7061634477114",
		worker: {
			name,
			compatibilityDate: "2023-08-17",
			compatibilityFlags: ["nodejs_compat", "nodejs_compat_v2"],
			entrypoint: "src/index.ts",
			workersDev: false,
			observability: { enabled: true },
			triggers: testing
				? [
						triggers.fetch({
							pattern: "playground-testing.devprod.cloudflare.dev/*",
							zone: "devprod.cloudflare.dev",
						}),
						triggers.fetch({
							pattern: "*.playground-testing.devprod.cloudflare.dev/*",
							zone: "devprod.cloudflare.dev",
						}),
					]
				: [
						triggers.fetch({
							pattern: "playground.devprod.cloudflare.dev/*",
							zone: "playground.devprod.cloudflare.dev",
						}),
						triggers.fetch({
							pattern: "*.cloudflarepreviews.com/*",
							zone: "cloudflarepreviews.com",
						}),
					],
			env: {
				ACCOUNT_ID: bindings.text("f2ba8b5dd703a7dca481f2ea46e19296"),
				SENTRY_DSN: bindings.text(
					"https://0ff0cac6ca8b492d8b551626a7b9670c@sentry10.cfdata.org/978"
				),
				workersDev: bindings.text("workers-playground-users.workers.dev"),
				API_TOKEN: bindings.secret(),
				PROMETHEUS_TOKEN: !testing && bindings.secret(),
				SENTRY_ACCESS_CLIENT_SECRET: !testing && bindings.secret(),
				SENTRY_ACCESS_CLIENT_ID: !testing && bindings.secret(),
				UserSession: bindings.durableObject({
					worker: name,
					exportName: "UserSession",
				}),
				CF_VERSION_METADATA: bindings.versionMetadata(),
				WSHIM_SOCKET: {
					type: "unsafe:internal_service_http",
					service: "wshim",
				},
			},
			exports: {
				UserSession: exports.durableObject({ storage: "legacy-kv" }),
			},
		},
	};
});
