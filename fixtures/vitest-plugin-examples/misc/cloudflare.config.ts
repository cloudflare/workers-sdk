import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "misc",
		compatibilityDate: "2026-10-19",
		env: {
			// Defined by the auxiliary `other` Worker in `vitest.config.ts`
			OTHER_OBJECT: bindings.durableObject({
				worker: "other",
				exportName: "OtherObject",
			}),
		},
	},
});
