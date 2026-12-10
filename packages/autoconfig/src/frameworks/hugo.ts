import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { parseTOML } from "@cloudflare/workers-utils";
import { parse as parseYAML } from "yaml";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Static } from "./static";
import type { StaticSite } from "./framework-class";

/** The config file names that Hugo reads */
const CONFIG_NAMES = ["hugo", "config"];
const CONFIG_EXTENSIONS = ["toml", "yaml", "yml", "json"];

/** Hugo, a site generator whose build writes only static files */
export class Hugo extends Static {
	override findStaticSite(projectPath: string): StaticSite {
		return { outputDir: readPublishDir(projectPath) };
	}
}

/**
 * Reads `publishDir` the way a production `hugo` build does: from the root config file, then the
 * `config/_default` and `config/production` directories, each overriding the one before.
 *
 * @param projectPath The path of the project
 * @returns The directory, relative to the project, or `undefined` if no config sets one inside it
 * @throws {AutoConfigFrameworkConfigurationError} If the project root or one of those directories
 * has more than one config file
 */
function readPublishDir(projectPath: string): string | undefined {
	const configs = [
		projectPath,
		join(projectPath, "config", "_default"),
		join(projectPath, "config", "production"),
	].flatMap((directory) => findConfigFile(projectPath, directory) ?? []);

	let publishDir: string | undefined;
	for (const path of configs) {
		publishDir = readSetting(path, "publishDir") ?? publishDir;
	}
	if (publishDir === undefined || publishDir === "") {
		return undefined;
	}
	const directory =
		relative(projectPath, resolve(projectPath, publishDir)) || ".";
	return directory.startsWith("..") || isAbsolute(directory)
		? undefined
		: directory;
}

/**
 * Finds the one Hugo config file in a directory.
 *
 * @param projectPath The path of the project
 * @param directory The directory to look in
 * @returns The config file, or `undefined` if there is none
 * @throws {AutoConfigFrameworkConfigurationError} If there's more than one, since which settings
 * win would depend on Hugo's file order
 */
function findConfigFile(
	projectPath: string,
	directory: string
): string | undefined {
	const paths = CONFIG_NAMES.flatMap((name) =>
		CONFIG_EXTENSIONS.map((ext) => join(directory, `${name}.${ext}`))
	).filter((path) => existsSync(path));
	if (paths.length > 1) {
		throw new AutoConfigFrameworkConfigurationError(
			`This project has more than one Hugo config file in one place (${paths
				.map((path) => `\`${relative(projectPath, path)}\``)
				.join(
					", "
				)}), so cf won't guess which one sets the output folder. Build the site, then run \`cf deploy <directory>\` with the folder Hugo writes to.`,
			{ telemetryMessage: "autoconfig hugo multiple config files" }
		);
	}
	return paths[0];
}

/**
 * Reads a top-level string setting from a Hugo config file. Hugo ignores the case of setting
 * names, so this does too.
 *
 * @param path The config file
 * @param name The setting's name, as Hugo documents it
 * @returns The setting, or `undefined` if the file doesn't set it or can't be read
 */
function readSetting(path: string, name: string): string | undefined {
	let config: unknown;
	try {
		const text = readFileSync(path, "utf8");
		const ext = extname(path);
		config =
			ext === ".toml"
				? parseTOML(text, path)
				: ext === ".json"
					? JSON.parse(text)
					: parseYAML(text, { merge: true });
	} catch {
		return undefined;
	}
	if (typeof config !== "object" || config === null) {
		return undefined;
	}
	const value = Object.entries(config).find(
		([key]) => key.toLowerCase() === name.toLowerCase()
	)?.[1];
	return typeof value === "string" ? value : undefined;
}
