import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => ({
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
	define: {
		ROOT: JSON.stringify(
			mode === "testing"
				? "playground-testing/devprod/cloudflare/dev"
				: "playground/devprod/cloudflare/dev"
		),
		PREVIEW: JSON.stringify(
			mode === "testing"
				? "playground-testing.devprod.cloudflare.dev"
				: "cloudflarepreviews.com"
		),
	},
	server: {
		port: 8787,
		// Hono matches routes against the request hostname as well as its path.
		allowedHosts:
			mode === "testing"
				? [".playground-testing.devprod.cloudflare.dev"]
				: ["playground.devprod.cloudflare.dev", ".cloudflarepreviews.com"],
	},
}));
