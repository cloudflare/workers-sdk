import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
		}),
	],
	fmt: {
		printWidth: 80,
		trailingComma: "es5",
		useTabs: true,
		ignorePatterns: ["worker-configuration.d.ts"],
	},
	lint: {
		ignorePatterns: ["worker-configuration.d.ts"],
		jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
		rules: {
			"vite-plus/prefer-vite-plus-imports": "error",
			"no-unused-vars": ["warn", { args: "none" }],
		},
		options: { typeAware: true, typeCheck: true },
	},
});
