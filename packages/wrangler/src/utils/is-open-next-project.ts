import { readdir } from "node:fs/promises";
import { getInstalledPackageVersion } from "@cloudflare/autoconfig";

/**
 * Discerns if the project is an open-next one. This check is performed in an assertive way to ensure that
 * no false positives happen.
 *
 * @param projectRoot The path to the project's root
 * @returns true if the project is an open-next one, false otherwise
 */
export async function isOpenNextProject(projectRoot: string) {
	try {
		const dirFiles = await readdir(projectRoot);

		const nextConfigFile = dirFiles.find((file) =>
			/^next\.config\.(m|c)?(ts|js)$/.test(file)
		);

		if (!nextConfigFile) {
			// If there is no next config file then the project is not a Next.js one
			return false;
		}

		const openNextConfigFile = dirFiles.find((file) =>
			/^open-next\.config\.(ts|js)$/.test(file)
		);

		if (!openNextConfigFile) {
			// If there is no open-next config file then the project is not an OpenNext one
			return false;
		}

		const openNextVersion = getInstalledPackageVersion(
			"@opennextjs/cloudflare",
			projectRoot,
			{
				// We stop at the projectPath/root just to make extra sure we don't hit false positives
				stopAtProjectPath: true,
			}
		);

		return openNextVersion !== undefined;
	} catch {
		// If any error is thrown then we simply assume that we're not running in an OpenNext project
		return false;
	}
}
