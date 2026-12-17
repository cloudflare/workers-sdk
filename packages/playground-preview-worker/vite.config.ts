import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ command, isPreview }) => ({
	define: { LOCAL_DEV: JSON.stringify(command === "serve" && !isPreview) },
	plugins: [
		cloudflare({
			types: { includeRuntime: false },
			config(config) {
				if (command === "serve" && !isPreview) {
					// Let Vite handle its client modules and hot updates in development.
					return {
						...config,
						worker: {
							...config.worker,
							// The Vite module runner uses Durable Object RPC.
							compatibilityFlags: [
								...(config.worker.compatibilityFlags ?? []),
								"rpc",
							],
							assets: { ...config.worker.assets, runWorkerFirst: false },
						},
					};
				}
				return config;
			},
		}),
	],
	build: {
		// The public proxy forwards the /playground path to this Worker.
		assetsDir: "playground/assets",
	},
}));
