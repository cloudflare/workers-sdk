import * as fsp from "node:fs/promises";
import { createPlugin } from "../utils";

/**
 * Plugin to load the generated `.cloudflare/workers.js` module in Worker
 * environments. The config plugin denies `.cloudflare/` to Vite's file
 * loading in dev, but this module only re-exports `cloudflare:workers` and
 * Worker code imports it through `package.json` `imports`.
 */
export const workerModulePlugin = createPlugin("worker-module", (ctx) => {
	return {
		applyToEnvironment(environment) {
			return ctx.getWorkerConfig(environment.name) !== undefined;
		},
		load: {
			filter: { id: /\/\.cloudflare\/workers\.js$/ },
			handler(id) {
				return fsp.readFile(id, "utf8");
			},
		},
	};
});
