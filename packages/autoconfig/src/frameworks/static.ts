import { posix, sep } from "node:path";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
	StaticSite,
} from "./framework-class";

export class Static extends Framework {
	override findStaticSite(_projectPath: string): StaticSite {
		return {};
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
		// The deploy script names the build and the directory, so deploying doesn't depend on
		// detection, and the user can see and change both
		packageJsonScriptsOverrides:
			target === "cf"
				? { deploy: getStaticDeployCommand(outputDir, buildCommand) }
				: undefined,
	};
}

/**
 * Writes the command that deploys a static site: its build, if it has one, then
 * `cf deploy <directory>`, which uploads the directory as it is. A directory name with spaces
 * runs the same in sh and in Windows cmd, either of which can run a package.json script.
 *
 * @param directory The static site's directory, relative to the project
 * @param buildCommand The command that builds the site, if it has one
 * @returns The command, with the directory in double quotes unless it's a plain path
 */
export function getStaticDeployCommand(
	directory: string,
	buildCommand?: string
): string {
	const portableDirectory = directory.split(sep).join(posix.sep);
	const deployCommand = /^[\w./-]+$/.test(portableDirectory)
		? `cf deploy ${portableDirectory}`
		: `cf deploy "${portableDirectory}"`;
	return buildCommand ? `${buildCommand} && ${deployCommand}` : deployCommand;
}

/**
 * Checks that the directory is project-relative, avoids build metadata, and can be
 * written as a single argument in a package script. Require forward slashes: Windows
 * accepts them, while POSIX treats a backslash as part of a filename.
 */
export function isStaticOutputDirectory(directory: string): boolean {
	const relative = directory.replace(/^\.\//, "");
	const [topLevel] = relative.toLowerCase().split("/");
	return (
		topLevel !== ".cloudflare" &&
		topLevel !== ".next" &&
		/^[\w.]/.test(relative) &&
		!/[^\w. /-]/.test(relative) &&
		relative
			.split("/")
			.every(
				(part) => part.trim() === part && part !== "" && !part.endsWith(".")
			)
	);
}
