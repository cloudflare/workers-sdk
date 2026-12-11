import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
	plugins: [cloudflare()],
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
