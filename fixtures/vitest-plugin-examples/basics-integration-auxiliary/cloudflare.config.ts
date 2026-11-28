import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "basics-integration-auxiliary",
		compatibilityDate: "2024-01-01",
		entrypoint,
	},
});
