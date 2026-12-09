import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	server: {
		port: 8787,
		// Use these hostnames in local requests to exercise host-based routes.
		allowedHosts: [
			".preview.cloudflarepreviews.com",
			".rawhttp.cloudflarepreviews.com",
		],
	},
});
