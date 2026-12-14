import { existsSync } from "node:fs";
import { join } from "node:path";
import { logRaw } from "@cloudflare/cli-shared-helpers";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { maybeAppendWranglerToGitIgnoreLikeFile } from "@cloudflare/cli-shared-helpers/gitignore";
import { getFrameworkCli, runFrameworkGenerator } from "frameworks/index";
import { getWorkerdCompatibilityDate } from "helpers/compatDate";
import { usesTypescript, writeFile } from "helpers/files";
import { detectPackageManager } from "helpers/packageManagers";
import { CF_TYPES_PATH, usesCfCli } from "../../src/cf/config";
import type { TemplateConfig } from "../../src/templates";
import type { C3Context, PackageJson } from "types";

const { npm } = detectPackageManager();

const generate = async (ctx: C3Context) => {
	await runFrameworkGenerator(ctx, ["create", ctx.project.name]);

	const { dlx } = detectPackageManager();
	await runCommand(
		[
			...dlx,
			getFrameworkCli(ctx),
			"add",
			"--no-install",
			"--no-git-check",
			"sveltekit-adapter=adapter:cloudflare",
		],
		{ cwd: ctx.project.path }
	);

	// The adapter supports optional configuration, but C3 uses this file to
	// identify cf projects and preserve the selected Worker name.
	const configPath = join(ctx.project.path, "cloudflare.config.ts");
	if (!existsSync(configPath)) {
		writeFile(
			configPath,
			`import type { CloudflareConfig } from "cf/config";

export default {
	worker: {
		name: ${JSON.stringify(ctx.project.name)},
		compatibilityDate: ${JSON.stringify(getWorkerdCompatibilityDate())},
		observability: { enabled: true },
	},
} satisfies CloudflareConfig;
`
		);
	}
	maybeAppendWranglerToGitIgnoreLikeFile(join(ctx.project.path, ".gitignore"), {
		additionalEntries: [".cloudflare"],
	});

	logRaw("");
};

const wranglerTypesPath = "./src/worker-configuration.d.ts";
const config: TemplateConfig = {
	configVersion: 1,
	id: "svelte",
	frameworkCli: "sv",
	// The adapter uses cf, which requires these Node.js versions.
	frameworkCliNodeVersion: "^22.23.0 || ^24.22.0 || ^26.12.0",
	displayName: "SvelteKit",
	platform: "workers",
	languages: ["js", "ts"],
	path: "templates/svelte",
	generate,
	transformPackageJson: async (original: PackageJson, ctx: C3Context) => {
		const usesCf = usesCfCli(ctx.project.path);
		let scripts: Record<string, string> = {
			preview: `${npm} run build && ${usesCf ? "vite preview" : "wrangler dev"}`,
			deploy: usesCf ? "cf deploy" : `${npm} run build && wrangler deploy`,
		};

		if (usesTypescript(ctx)) {
			scripts = {
				...scripts,
				"cf-typegen": usesCf
					? "cf workers types"
					: `wrangler types --include-main-module=false ${wranglerTypesPath}`,
			};
		}

		return { scripts };
	},
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
	typesPath: CF_TYPES_PATH,
};
export default config;
