import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["e2e/autoconfig/frameworks.test.ts"],
		maxConcurrency: 3,
		testTimeout: 720_000,
		hookTimeout: 180_000,
		reporters: ["verbose"],
	},
});
