import { existsSync } from "node:fs";
import { join } from "node:path";
import { warn } from "@cloudflare/cli-shared-helpers";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { readJSON } from "./files";
import { detectPackageManager } from "./packageManagers";
import type { C3Context, PackageJson } from "types";

export const usesVitePlus = (projectPath: string) => {
	const pkgJsonPath = join(projectPath, "package.json");
	if (!existsSync(pkgJsonPath)) {
		return false;
	}
	const { dependencies, devDependencies } = readJSON(
		pkgJsonPath
	) as PackageJson;
	return Boolean(dependencies?.["vite-plus"] ?? devDependencies?.["vite-plus"]);
};

/**
 * C3 rewrites files such as `package.json`, `wrangler.jsonc` and
 * `tsconfig.json` after copying a template. Format the project with Vite+ so
 * that `vp check` passes on a freshly created project.
 */
export const formatVitePlusProject = async (ctx: C3Context) => {
	if (ctx.template.frameworkCli || !usesVitePlus(ctx.project.path)) {
		return;
	}

	const { npx } = detectPackageManager();
	const fmtCmd = [npx, "vp", "fmt"];
	try {
		await runCommand(fmtCmd, {
			cwd: ctx.project.path,
			silent: true,
			startText: "Formatting your application with Vite+",
			doneText: `${brandColor("formatted")} ${dim(`via \`${fmtCmd.join(" ")}\``)}`,
		});
	} catch {
		warn(
			`Failed to format your application. Run \`${fmtCmd.join(" ")}\` to format it.`
		);
	}
};
