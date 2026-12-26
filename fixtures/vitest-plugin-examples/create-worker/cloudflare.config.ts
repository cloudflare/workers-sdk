import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "create-worker",
		compatibilityDate: "2026-10-19",
		entrypoint,
		env: {
			GREETING: bindings.text("Hello"),
			CACHE: bindings.kv({ id: "00000000000000000000000000000000" }),
			DB: bindings.d1({
				name: "notes",
				id: "00000000-0000-0000-0000-000000000000",
			}),
			FILES: bindings.r2({ name: "files" }),
			COUNTER: bindings.durableObject({
				worker: "create-worker",
				exportName: "Counter",
			}),
			GREETINGS: bindings.workflow({
				name: "greeting-workflow",
				worker: "create-worker",
				exportName: "GreetingWorkflow",
			}),
		},
		exports: {
			Counter: exports.durableObject({ storage: "sqlite" }),
			GreetingWorkflow: exports.workflow({ name: "greeting-workflow" }),
		},
	},
});
