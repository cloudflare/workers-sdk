import { cloudflare } from "@cloudflare/vite-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [cloudflare({ inspectorPort: false, persistState: false })],
	test: {
		include: ["src/**/*.test.ts"],
		browser: {
			enabled: true,
			headless: true,
			provider: playwright(),
			instances: [{ browser: "chromium" }],
		},
	},
});
