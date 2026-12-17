import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	build: {
		// The public proxy serves the landing page and its bundled assets under /playground.
		assetsDir: "playground/assets",
	},
});
