import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "turbo-r2-archive",
		compatibilityDate: "2024-04-03",
		entrypoint: "src/index.ts",
		env: {
			R2_ARTIFACT_ARCHIVE: bindings.r2({
				name: "turbo-cache-v2",
			}),
			// The deployed Worker has this secret provisioned separately.
			TURBO_TOKEN: mode === "development" && bindings.secret(),
		},
	},
}));
