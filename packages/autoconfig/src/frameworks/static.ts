import { posix, sep } from "node:path";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class Static extends Framework {
	override isStaticSite(): boolean {
		return true;
	}

	configure(options: ConfigurationOptions): ConfigurationResults {
		return configureStaticSite(options);
	}
}

/**
 * Sets up a site whose build writes only static files, which are deployed without a Worker.
 *
 * @param options The setup options
 * @returns The setup results
 */
export function configureStaticSite({
	outputDir,
	target,
	buildCommand,
}: ConfigurationOptions): ConfigurationResults {
	return {
		// cf writes the assets of a static site itself, without Wrangler
		buildTool: target === "cf" ? undefined : "wrangler",
		workerConfig: {},
		buildConfig: { assetsDirectory: outputDir },
		optionalCloudflareConfig: target === "cf",
		// cf doesn't save a static site's directory, so the deploy script names it. A site with a
		// build gets plain `cf deploy`, which builds before it deploys.
		packageJsonScriptsOverrides:
			target === "cf" && !buildCommand
				? { deploy: getStaticDeployCommand(outputDir) }
				: undefined,
	};
}

/**
 * Writes `cf deploy <directory>` so that a directory name with spaces runs the same in sh and in
 * Windows cmd, either of which can run a package.json script.
 *
 * @param directory The static site's directory, relative to the project
 * @returns The command, with the directory in double quotes unless it's a plain path
 */
export function getStaticDeployCommand(directory: string): string {
	const portableDirectory = directory.split(sep).join(posix.sep);
	return /^[\w./-]+$/.test(portableDirectory)
		? `cf deploy ${portableDirectory}`
		: `cf deploy "${portableDirectory}"`;
}
