import { logRaw, warn } from "@cloudflare/cli-shared-helpers";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import { runFrameworkGenerator } from "frameworks/index";
import { readJSON } from "helpers/files";
import { detectPackageManager } from "helpers/packageManagers";
import type { TemplateConfig } from "../../src/templates";
import type { C3Context, PackageJson } from "types";

const { npm } = detectPackageManager();

const generate = async (ctx: C3Context) => {
	await runFrameworkGenerator(ctx, [
		// @tanstack/cli uses `create` as a subcommand
		"create",
		ctx.project.name,
		"--deployment",
		"cloudflare",
		"--framework",
		"react",
		// c3 will later install the dependencies
		"--no-install",
		// to prevent asking about git twice, just let c3 do it
		"--no-git",
	]);

	logRaw(""); // newline
};

const configure = async () => {
	const { scripts } = readJSON("package.json") as PackageJson;
	if (!scripts?.["generate-routes"]) {
		return;
	}
	try {
		await runCommand([npm, "run", "generate-routes"], {
			silent: true,
			startText: "Generating the TanStack route tree",
			doneText: `${brandColor("generated")} ${dim("src/routeTree.gen.ts")}`,
		});
	} catch (error) {
		if (error instanceof CancelError) {
			throw error;
		}
		warn(
			`TanStack route generation failed. Run \`${npm} run generate-routes\` in your project to retry.`
		);
		// The last lines of the captured build output say why it failed.
		logRaw(
			dim((error as Error).message.trim().split("\n").slice(-20).join("\n"))
		);
	}
};

const config: TemplateConfig = {
	configVersion: 1,
	id: "tanstack-start",
	platform: "workers",
	languages: ["ts"],
	frameworkCli: "@tanstack/cli",
	frameworkCliNodeVersion: "^20.17.0 || >=22.9.0",
	displayName: "TanStack Start",
	generate,
	configure,
	transformPackageJson: async () => ({
		scripts: {
			deploy: `${npm} run build && wrangler deploy`,
			preview: `${npm} run build && vite preview`,
			"cf-typegen": `wrangler types`,
		},
	}),
	devScript: "dev",
	deployScript: "deploy",
	previewScript: "preview",
};
export default config;
