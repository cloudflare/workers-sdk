import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "devprod-status-bot",
		compatibilityDate: "2023-09-29",
		entrypoint: "src/index.ts",
		workersDev: true,
		triggers: [],
		observability: {
			enabled: true,
		},
		env: {
			AI: bindings.ai({}),
		},
	},
});
