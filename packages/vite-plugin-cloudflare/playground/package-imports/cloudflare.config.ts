import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { worker as workerB } from "./worker-b/cloudflare.config.ts";

export default defineConfig({
	worker: {
		name: "worker-a",
		entrypoint,
		compatibilityDate: "2024-12-30",
		env: {
			GREETING: bindings.text("Hello from Worker A"),
			WORKER_B: bindings.worker({ worker: workerB }),
		},
	},
});
