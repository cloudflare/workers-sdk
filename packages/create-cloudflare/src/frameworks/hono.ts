import { logRaw } from "@cloudflare/cli-shared-helpers";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { detectPackageManager } from "helpers/packageManagers";
import { writePnpmBuildApprovals } from "helpers/pnpmBuildApprovals";
import { runFrameworkGenerator } from "./index";
import type { C3Context } from "types";

/**
 * Scaffold a Hono project, then approve and build C3's pnpm dependencies.
 * @param ctx - The C3 context containing the target project.
 * @param template - The Hono starter for the selected platform.
 */
export async function generateHonoProject(
	ctx: C3Context,
	template: "cloudflare-pages" | "cloudflare-workers"
) {
	const { name: pm } = detectPackageManager();

	await runFrameworkGenerator(
		ctx,
		[ctx.project.name, "--template", template, "--install", "--pm", pm],
		{
			// create-hono cannot skip installation. Leave unapproved scripts blocked
			// without aborting before C3 can write its build approvals.
			env: pm === "pnpm" ? { pnpm_config_strict_dep_builds: "false" } : {},
		}
	);

	if (pm === "pnpm") {
		writePnpmBuildApprovals(ctx.project.path);
		// Updating the approvals alone does not run previously skipped builds.
		await runCommand([pm, "rebuild", "esbuild", "workerd"], {
			cwd: ctx.project.path,
			silent: true,
			startText: "Building dependencies",
		});
	}

	logRaw("");
}
