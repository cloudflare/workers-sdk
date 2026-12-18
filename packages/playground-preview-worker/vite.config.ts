import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare({ types: { includeRuntime: false } })],
	build: {
		// Keep public asset URLs under the /playground route.
		assetsDir: "playground/assets",
	},
});
