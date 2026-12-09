import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
	plugins: [
		cloudflare({
			config(config) {
				if (command === "serve" && config.worker) {
					// The Vite dev runner uses RPC. Deployments keep their existing flags.
					config.worker.compatibilityFlags = [
						...(config.worker.compatibilityFlags ?? []),
						"rpc",
					];
					config.worker.env = {
						...config.worker.env,
						ALERTS_WEBHOOK: bindings.secret(),
						API_ISSUES_WEBHOOK: bindings.secret(),
						GITHUB_PAT: bindings.secret(),
						PROD_TEAM_ONLY_WEBHOOK: bindings.secret(),
						PROD_WEBHOOK: bindings.secret(),
						PROD_WRANGLER_CONTRIBUTORS_WEBHOOK: bindings.secret(),
						TEST_WEBHOOK: bindings.secret(),
						PRESHARED_SECRET: bindings.secret(),
					};
				}
				return config;
			},
		}),
	],
	server: { port: 8787 },
}));
