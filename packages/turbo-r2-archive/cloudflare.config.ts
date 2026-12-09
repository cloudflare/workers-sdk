import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "turbo-r2-archive",
		compatibilityDate: "2024-04-03",
		entrypoint: "src/index.ts",
		env: {
			R2_ARTIFACT_ARCHIVE: bindings.r2({
				name: "turbo-cache-v2",
			}),
			TURBO_TOKEN: bindings.secret(),
		},
	},
});
