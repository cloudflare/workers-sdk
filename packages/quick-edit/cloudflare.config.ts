import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "quick-edit",
		compatibilityDate: "2025-07-01",
		entrypoint: "src/index.ts",
		env: {
			ASSETS: bindings.assets(),
		},
	},
});
