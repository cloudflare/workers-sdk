import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "auxiliary-worker",
		compatibilityDate: "2025-11-01",
		compatibilityFlags: ["nodejs_compat", "enable_ctx_exports"],
		entrypoint,
		env: {
			NAME: bindings.text("AuxiliaryWorker"),
		},
	},
});
