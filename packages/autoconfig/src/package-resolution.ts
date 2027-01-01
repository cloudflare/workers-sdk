import { existsSync } from "node:fs";
import { join } from "node:path";
import { parsePackageJSON, readFileSync } from "@cloudflare/workers-utils";
import type { PackageJSON } from "@cloudflare/workers-utils";

/** An installed package's directory and parsed manifest. */
export interface ResolvedInstalledPackage {
	directory: string;
	packageJson: PackageJSON & { bin?: string | Record<string, string> };
}

/**
 * Find an installed package in the supplied node_modules directories, nearest first.
 * Pass AutoConfigDetails.nodeModulesPaths to stay within the detected workspace.
 * Only the listed directories are searched; no additional ancestors are visited.
 * A malformed or unreadable nearer manifest returns undefined without falling
 * back to another installation.
 */
export function resolveInstalledPackage(
	nodeModulesPaths: readonly string[],
	packageName: string
): ResolvedInstalledPackage | undefined {
	for (const nodeModules of nodeModulesPaths) {
		const directory = join(nodeModules, packageName);
		const path = join(directory, "package.json");
		if (!existsSync(path)) {
			continue;
		}
		try {
			return {
				directory,
				packageJson: parsePackageJSON(readFileSync(path), path),
			};
		} catch {
			// A broken nearer install must not silently select another version.
			return;
		}
	}
}
