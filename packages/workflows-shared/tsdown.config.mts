import { defineConfig } from "tsdown";

export default defineConfig({
	entry: { "local-binding-worker": "src/local-binding-worker.ts" },
	format: "esm",
	target: "esnext",
	platform: "neutral",
	outExtensions: () => ({ js: ".mjs" }),
	dts: false,
	sourcemap: true,
	deps: {
		neverBundle: [/^cloudflare:/],
		alwaysBundle: [/.*/],
		onlyBundle: false,
	},
});
