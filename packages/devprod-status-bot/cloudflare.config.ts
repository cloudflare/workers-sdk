import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "e35fd947284363a46fd7061634477114",
	worker: {
		name: "devprod-status-bot",
		compatibilityDate: "2024-04-03",
		entrypoint: "src/index.ts",
		workersDev: true,
		triggers: [],
		observability: {
			enabled: true,
		},
		env: {
			AI: bindings.ai({}),
			ALERTS_WEBHOOK: bindings.secret(),
			API_ISSUES_WEBHOOK: bindings.secret(),
			GITHUB_PAT: bindings.secret(),
			PROD_TEAM_ONLY_WEBHOOK: bindings.secret(),
			PRESHARED_SECRET: bindings.secret(),
		},
	},
});
