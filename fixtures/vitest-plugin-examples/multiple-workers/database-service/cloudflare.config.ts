import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "database-service",
		compatibilityDate: "2024-01-01",
		entrypoint,
		env: {
			KV_NAMESPACE: bindings.kv({ id: "00000000000000000000000000000000" }),
		},
	},
});
