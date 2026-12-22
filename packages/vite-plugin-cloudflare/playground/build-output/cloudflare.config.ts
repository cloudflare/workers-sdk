import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "build-output-worker",
		entrypoint,
		compatibilityDate: "2026-05-18",
		observability: { enabled: true },
		env: {
			MY_TEXT: bindings.text("hello from text binding"),
		},
	},
});
