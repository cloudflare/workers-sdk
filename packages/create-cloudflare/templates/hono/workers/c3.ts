import { logRaw } from "@cloudflare/cli-shared-helpers";
import { runFrameworkGenerator } from "frameworks/index";
import { detectPackageManager } from "helpers/packageManagers";
import type { TemplateConfig } from "../../../src/templates";
import type { C3Context } from "types";

const generate = async (ctx: C3Context) => {
	const { name: pm } = detectPackageManager();

	await runFrameworkGenerator(ctx, [
		ctx.project.name,
		"--template",
		"cloudflare-workers",
		"--install",
		"--pm",
		pm,
	]);

	logRaw("");
};

const config: TemplateConfig = {
	configVersion: 1,
	id: "hono",
	frameworkCli: "create-hono",
	// The cf CLI in Hono's Workers starter requires these Node.js versions.
	frameworkCliNodeVersion: "^22.23.0 || ^24.22.0 || ^26.12.0",
	displayName: "Hono",
	platform: "workers",
	languages: ["ts"],
	path: "templates/hono/workers",
	generate,
	transformPackageJson: async () => {
		const { npm } = detectPackageManager();
		return {
			scripts: {
				"cf-typegen": "cf workers types",
				preview: `${npm} run build && vite preview`,
			},
		};
	},
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
};
export default config;
