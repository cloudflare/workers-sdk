import { isVoidProject } from "@cloudflare/autoconfig";
import { UserError } from "@cloudflare/workers-utils";
import { getPackageManager } from "../package-manager";
import type { Config } from "@cloudflare/workers-utils/config";

/** Wrangler commands that refuse to deploy a Void app. */
type GuardedCommand = "deploy" | "versions upload";

interface ProjectSelection {
	config: Pick<Config, "userConfigPath">;
	/** The `--config` argument, when the user passed one. */
	explicitConfigPath: string | undefined;
	/** The resolved script argument, when the command received one. */
	scriptPath: string | undefined;
	/** The `--assets` argument, when the user passed one. */
	assetsPath: string | undefined;
}

/**
 * Stops `wrangler deploy` and `wrangler versions upload` in a Void app (https://void.cloud).
 * Void builds the app, provisions its resources and generates its own Wrangler configuration
 * when it deploys, so Wrangler would find nothing to deploy, or deploy the wrong thing.
 *
 * Wrangler doesn't run `void deploy` for the user: it provisions resources and applies
 * database migrations, and takes different arguments than Wrangler.
 *
 * A Wrangler configuration file, `--config`, a script or `--assets` selects what to deploy,
 * so the guard leaves those deployments alone.
 *
 * @param selection What the command was asked to deploy
 * @param commandName The Wrangler command being run
 * @throws {UserError} If the working directory is a Void app
 */
export async function assertNotVoidProject(
	{ config, explicitConfigPath, scriptPath, assetsPath }: ProjectSelection,
	commandName: GuardedCommand
): Promise<void> {
	if (
		config.userConfigPath !== undefined ||
		explicitConfigPath !== undefined ||
		scriptPath !== undefined ||
		assetsPath !== undefined ||
		!isVoidProject(process.cwd())
	) {
		return;
	}

	const { npx } = await getPackageManager();
	const voidDeploy = `${npx} void deploy --platform cloudflare`;
	throw new UserError(
		commandName === "deploy"
			? `It looks like you've run \`wrangler deploy\` in a Void app.\n` +
					`Void builds, provisions and deploys its apps itself, so Wrangler can't deploy this project.\n` +
					`Please run \`${voidDeploy}\` instead.\n` +
					`In Workers Builds, leave the build command empty and set the deploy command to \`${voidDeploy}\`.`
			: `It looks like you've run \`wrangler versions upload\` in a Void app.\n` +
					`Void builds and deploys its apps itself, and can't upload preview versions from Workers Builds yet.\n` +
					`In Workers Builds, clear "Enable Preview Builds" under Settings > Build > Branch control.\n` +
					`To deploy a preview, run \`${voidDeploy} --preview <name>\`. To deploy to production, run \`${voidDeploy}\`.`,
		{
			telemetryMessage: `${commandName} void project unsupported`,
		}
	);
}
