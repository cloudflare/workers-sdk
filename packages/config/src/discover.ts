import { statSync } from "node:fs";
import * as path from "node:path";
import { ConfigConflictError } from "./errors";

/** Standard filenames for an authored Cloudflare project config. */
export const CLOUDFLARE_CONFIG_FILENAMES = [
	"cloudflare.config.ts",
	"cloudflare.config.json",
] as const;

/** Find a Cloudflare project config in the given directory. */
export function findConfigFile(directory: string): string | undefined {
	const configPaths = CLOUDFLARE_CONFIG_FILENAMES.map((name) =>
		path.resolve(directory, name)
	).filter((candidate) =>
		statSync(candidate, { throwIfNoEntry: false })?.isFile()
	);
	if (configPaths.length > 1) {
		throw new ConfigConflictError(path.resolve(directory));
	}
	return configPaths[0];
}

/** Whether the config path names a JSON file. */
export function isJsonConfigPath(configPath: string): boolean {
	return configPath.toLowerCase().endsWith(".json");
}
