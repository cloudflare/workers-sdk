import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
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
					config.worker.env = {
						...config.worker.env,
						TURBO_TOKEN: bindings.secret(),
					};
				}
				return config;
			},
		}),
	],
	server: { port: 8787 },
}));
