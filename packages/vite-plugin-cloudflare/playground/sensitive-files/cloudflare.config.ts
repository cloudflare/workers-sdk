import { bindings, defineConfig } from "cf/config";
import { compatibilityDate } from "./constants.ts";
import { workerName } from "./shared.ts";
import * as entrypoint from "./worker-a/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: workerName,
		entrypoint,
		compatibilityDate,
		env: {
			WORKER_B: bindings.worker({ worker: "worker-b" }),
			DEV_VAR: bindings.secret(),
			ENV_VAR: bindings.secret(),
			STAGING_ENV_VAR: bindings.secret(),
		},
	},
});
