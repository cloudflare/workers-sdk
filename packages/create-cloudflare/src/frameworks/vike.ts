import { join } from "node:path";
import { readJSON, writeJSON } from "helpers/files";
import semver from "semver";
import type { C3Context, PackageJson } from "types";

/**
 * Keep create-vike's Vike 0.4 React starter installable until its dependencies
 * are updated together. vike-react 0.6.34 and later require Vike 0.5.
 *
 * TODO: Remove this pin and its helper calls after upgrading create-vike
 * to a release that generates compatible Vike and vike-react dependency ranges.
 *
 * @param ctx The context of the generated Vike project.
 */
export function pinVikeReact(ctx: C3Context) {
	const packageJsonPath = join(ctx.project.path, "package.json");
	const packageJson = readJSON(packageJsonPath) as PackageJson;
	const vike =
		packageJson.dependencies?.vike ?? packageJson.devDependencies?.vike;
	if (!vike || !semver.validRange(vike) || !semver.subset(vike, "^0.4.0")) {
		return;
	}

	let changed = false;
	for (const dependencies of [
		packageJson.dependencies,
		packageJson.devDependencies,
	]) {
		if (dependencies?.["vike-react"]) {
			dependencies["vike-react"] = "0.6.33";
			changed = true;
		}
	}
	if (changed) {
		writeJSON(packageJsonPath, packageJson);
	}
}
