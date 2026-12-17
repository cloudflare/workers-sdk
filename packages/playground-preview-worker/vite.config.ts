import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare({ types: { includeRuntime: false } })],
	build: {
		// The public proxy forwards asset requests under /playground.
		assetsDir: "playground/assets",
	},
});
