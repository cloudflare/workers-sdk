import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [
		cloudflare({
			types: {
				includeRuntime: false,
			},
		}),
		tailwindcss(),
	],
	build: {
		// Keep public asset URLs under the /playground route.
		assetsDir: "playground/assets",
	},
});
