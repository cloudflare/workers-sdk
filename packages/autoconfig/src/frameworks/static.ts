import { posix, sep } from "node:path";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class Static extends Framework {
	configure({ outputDir, target }: ConfigurationOptions): ConfigurationResults {
		return {
			// cf writes the assets of a static site itself, without Wrangler
			buildTool: target === "cf" ? undefined : "wrangler",
			workerConfig: {},
			buildConfig: { assetsDirectory: outputDir },
			// cf doesn't save a static site's directory, so the deploy script names it
			...(target === "cf"
				? {
						optionalCloudflareConfig: true,
						packageJsonScriptsOverrides: {
							deploy: getStaticDeployCommand(outputDir),
						},
					}
				: {}),
		};
	}
}

/**
 * Writes `cf deploy <directory>` so that it runs the same in sh and in Windows cmd, either of
 * which can run a package.json script.
 *
 * @param directory The static site's directory, relative to the project
 * @returns The command, with the directory in double quotes unless it's a plain path
 * @throws {AutoConfigFrameworkConfigurationError} If the directory name has characters that
 * either shell acts on even inside double quotes
 */
export function getStaticDeployCommand(directory: string): string {
	const portableDirectory = directory.split(sep).join(posix.sep);
	if (/[$`"\\%!]/.test(portableDirectory)) {
		throw new AutoConfigFrameworkConfigurationError(
			`cf can't put the directory ${portableDirectory} in the deploy script, because shells give some of its characters a special meaning. Rename the directory, or run \`cf deploy <directory>\` yourself.`,
			{ telemetryMessage: "autoconfig static directory unsafe for scripts" }
		);
	}

	return /^[\w./-]+$/.test(portableDirectory)
		? `cf deploy ${portableDirectory}`
		: `cf deploy "${portableDirectory}"`;
}
