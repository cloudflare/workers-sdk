import assert from "node:assert";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { getOpenNextDeployFromEnv } from "@cloudflare/workers-utils";
import { logger } from "../logger";
import { getPackageManager } from "../package-manager";
import { isOpenNextProject } from "../utils/is-open-next-project";

/**
 * If appropriate (when `wrangler deploy` is run in an OpenNext project without setting the `OPEN_NEXT_DEPLOY` environment variable)
 * this function delegates the deployment operation to `@opennextjs/cloudflare`, otherwise it does nothing.
 *
 * @param projectRoot The path to the project's root
 * @returns true is the deployment has been delegated to open-next, false otherwise
 */
export async function maybeDelegateToOpenNextDeployCommand(
	projectRoot: string
): Promise<boolean> {
	if (await isOpenNextProject(projectRoot)) {
		const openNextDeploy = getOpenNextDeployFromEnv();
		if (!openNextDeploy) {
			logger.log(
				"OpenNext project detected, calling `opennextjs-cloudflare deploy`"
			);

			const deployArgIdx = process.argv.findIndex((arg) => arg === "deploy");
			assert(deployArgIdx !== -1, "Could not find `deploy` argument");
			const deployArguments = process.argv.slice(deployArgIdx + 1);

			const { npx } = await getPackageManager();

			await runCommand(
				[npx, "opennextjs-cloudflare", "deploy", ...deployArguments],
				{
					env: {
						// We set `OPEN_NEXT_DEPLOY` here so that it's passed through to the `wrangler deploy` command that OpenNext delegates to in order to prevent an infinite loop
						OPEN_NEXT_DEPLOY: "true",
					},
				}
			);

			return true;
		}
	}
	return false;
}
