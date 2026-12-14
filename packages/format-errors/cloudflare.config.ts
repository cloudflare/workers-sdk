import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "format-errors",
		compatibilityDate: "2024-04-03",
		entrypoint: "src/index.ts",
		workersDev: false,
		observability: {
			enabled: true,
		},
		domains: ["format-errors.devprod.cloudflare.dev"],
		env: {
			SENTRY_DSN: bindings.text(
				"https://1ff9df95733c4e7d9c31dc13ab05d44a@sentry10.cfdata.org/891"
			),
			PROMETHEUS_TOKEN: bindings.secret(),
			SENTRY_ACCESS_CLIENT_SECRET: bindings.secret(),
			SENTRY_ACCESS_CLIENT_ID: bindings.secret(),
			WSHIM_SOCKET: {
				type: "unsafe:internal_service_http",
				service: "wshim",
			},
		},
	},
});
