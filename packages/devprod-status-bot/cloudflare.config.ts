import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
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
			// The deployed Worker has these secrets provisioned separately.
			ALERTS_WEBHOOK: mode === "development" && bindings.secret(),
			API_ISSUES_WEBHOOK: mode === "development" && bindings.secret(),
			GITHUB_PAT: mode === "development" && bindings.secret(),
			PROD_TEAM_ONLY_WEBHOOK: mode === "development" && bindings.secret(),
			PRESHARED_SECRET: mode === "development" && bindings.secret(),
		},
	},
}));
