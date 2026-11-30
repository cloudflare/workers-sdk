import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseTOML } from "@cloudflare/workers-utils";
import { Static } from "./static";
import type { StaticSite } from "./framework-class";

/** Hugo, a site generator whose build writes only static files */
export class Hugo extends Static {
	override findStaticSite(projectPath: string): StaticSite {
		return { outputDir: readPublishDir(projectPath) };
	}
}

/**
 * Reads `publishDir` from the config file that Hugo uses: the first of `hugo` then `config`, each
 * with `.toml`, `.yaml`, `.yml` or `.json`. A YAML config isn't read.
 *
 * @param projectPath The path of the project
 * @returns The directory, relative to the project, or `undefined` if the config doesn't set one
 * that can be read
 */
function readPublishDir(projectPath: string): string | undefined {
	const configPath = ["hugo", "config"]
		.flatMap((name) =>
			["toml", "yaml", "yml", "json"].map((ext) =>
				join(projectPath, `${name}.${ext}`)
			)
		)
		.find((path) => existsSync(path));
	if (configPath === undefined) {
		return undefined;
	}

	let config: unknown;
	try {
		const text = readFileSync(configPath, "utf8");
		if (configPath.endsWith(".toml")) {
			config = parseTOML(text, configPath);
		} else if (configPath.endsWith(".json")) {
			config = JSON.parse(text);
		}
	} catch {
		return undefined;
	}
	if (typeof config !== "object" || config === null) {
		return undefined;
	}

	// Hugo reads its settings case-insensitively
	const publishDir = Object.entries(config).find(
		([key]) => key.toLowerCase() === "publishdir"
	)?.[1];
	if (typeof publishDir !== "string" || publishDir === "") {
		return undefined;
	}
	const directory =
		relative(projectPath, resolve(projectPath, publishDir)) || ".";
	return directory.startsWith("..") || isAbsolute(directory)
		? undefined
		: directory;
}
