import { cp } from "node:fs/promises";
import { defineConfig } from "tsdown";

export default defineConfig([
	{
		entry: { index: "src/index.ts" },
		clean: ["dist/index.mjs", "dist/index.d.ts", "dist/index.d.mts"],
		format: "esm",
		dts: true,
		outExtensions: () => ({ js: ".mjs", dts: ".d.ts" }),
	},
	{
		entry: ["src/runtime/**/*.ts"],
		outDir: "dist/runtime",
		format: "esm",
		dts: true,
		unbundle: true,
		outputOptions: { preserveModulesRoot: "src/runtime" },
		outExtensions: () => ({ js: ".mjs", dts: ".d.mts" }),
		hooks: {
			"build:done": () =>
				cp(
					"src/runtime/polyfill/package.json",
					"dist/runtime/polyfill/package.json"
				),
		},
	},
]);
