import { bindings, defineConfig } from "@cloudflare/config";

export default defineConfig({
	worker: {
		name: "shared-preview-storage",
		entrypoint: "./index.ts",
		compatibilityDate: "2024-12-30",
		env: {
			KV: bindings.kv({ id: "shared-preview-storage-kv" }),
		},
	},
});
