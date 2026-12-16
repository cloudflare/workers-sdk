import { bindings, defineConfig, defineWorker } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export const worker = defineWorker({
	name: "worker-b",
	entrypoint,
	compatibilityDate: "2024-12-30",
	env: {
		GREETING: bindings.text("Hello from Worker B"),
	},
});

export default defineConfig({ worker });
