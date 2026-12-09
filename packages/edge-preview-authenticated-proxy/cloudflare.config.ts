import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "edge-preview-authenticated-proxy",
		compatibilityDate: "2024-04-03",
		entrypoint: "src/index.ts",
		workersDev: false,
		observability: {
			enabled: true,
		},
		triggers: [
			triggers.fetch({
				pattern: "preview.cloudflarepreviews.com/*",
			}),
			triggers.fetch({
				pattern: "*.preview.cloudflarepreviews.com/*",
			}),
			triggers.fetch({
				pattern: "*.rawhttp.cloudflarepreviews.com/*",
			}),
		],
		env: {
			SENTRY_DSN: bindings.text(
				"https://1ff9df95733c4e7d9c31dc13ab05d44a@sentry10.cfdata.org/891"
			),
			PREVIEW: bindings.text("preview.cloudflarepreviews.com"),
			RAW_HTTP: bindings.text("rawhttp.cloudflarepreviews.com"),
			PROMETHEUS_TOKEN: bindings.secret(),
			SENTRY_ACCESS_CLIENT_SECRET: bindings.secret(),
			SENTRY_ACCESS_CLIENT_ID: bindings.secret(),
			TOKEN_LOOKUP: bindings.kv({
				// The Wrangler production and preview namespaces used the same ID.
				id: "76afd4161617490b9d2addc59b1e22e4",
			}),
			WSHIM_SOCKET: {
				type: "unsafe:internal_service_http",
				service: "wshim",
			},
		},
	},
});
