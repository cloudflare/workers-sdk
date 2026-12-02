import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	build: {
		outDir: "dist/observability",
	},
	plugins: [
		cloudflare({
			configPath: "./wrangler.observability.jsonc",
			inspectorPort: false,
			persistState: false,
		}),
	],
});
