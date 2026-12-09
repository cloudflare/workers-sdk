import { generateHonoProject } from "frameworks/hono";
import type { TemplateConfig } from "../../../src/templates";
import type { C3Context } from "types";

const generate = async (ctx: C3Context) => {
	await generateHonoProject(ctx, "cloudflare-pages");
};

const envInterfaceName = "CloudflareBindings";

const config: TemplateConfig = {
	configVersion: 1,
	id: "hono",
	frameworkCli: "create-hono",
	// create-hono removed its Pages starter in v0.19.
	frameworkCliPinnedVersion: "0.18.0",
	displayName: "Hono",
	copyFiles: {
		path: "./templates",
	},
	path: "templates/hono/pages",
	platform: "pages",
	languages: ["ts"],
	hidden: true,
	generate,
	transformPackageJson: async () => ({
		scripts: {
			"cf-typegen": `wrangler types --env-interface ${envInterfaceName}`,
			preview: "vite build && wrangler pages dev",
		},
	}),
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
	envInterfaceName,
};
export default config;
