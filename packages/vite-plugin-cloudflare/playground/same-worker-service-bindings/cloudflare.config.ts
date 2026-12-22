import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "worker",
		entrypoint,
		compatibilityDate: "2024-12-30",
		exports: {
			NamedEntrypoint: { type: "worker" },
			NestedEntrypoint: { type: "worker" },
		},
		env: {
			NAMED_ENTRYPOINT: bindings.worker({
				worker: "worker",
				exportName: "NamedEntrypoint",
			}),
			NESTED_ENTRYPOINT: bindings.worker({
				worker: "worker",
				exportName: "NestedEntrypoint",
			}),
			LEGACY: bindings.worker({
				worker: "worker",
				exportName: "legacy",
			}),
		},
	},
});
