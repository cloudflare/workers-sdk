import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "auth-service",
		compatibilityDate: "2024-01-01",
		entrypoint,
		env: {
			// A secret, stored in `.dev.vars` during development
			AUTH_PUBLIC_KEY: bindings.secret(),
		},
	},
});
