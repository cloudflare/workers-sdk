import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
	plugins: [
		cloudflare({
			config(config) {
				if (command === "serve" && config.worker) {
					// The Vite dev runner uses RPC.
					config.worker.compatibilityFlags = [
						...(config.worker.compatibilityFlags ?? []),
						"rpc",
					];
				}
				return config;
			},
		}),
	],
	server: {
		port: 8787,
		// Use these hostnames in local requests to exercise host-based routes.
		allowedHosts: [
			".preview.cloudflarepreviews.com",
			".rawhttp.cloudflarepreviews.com",
		],
	},
}));
