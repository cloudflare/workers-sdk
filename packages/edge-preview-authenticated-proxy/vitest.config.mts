import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
		}),
	],
	test: {
		reporters: ["default"],
		retry: 2,
		testTimeout: 50_000,
	},
});
