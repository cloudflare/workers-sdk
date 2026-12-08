import { existsSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { readFile, readJSON, writeFile, writeJSON } from "./files";
import { detectPackageManager } from "./packageManagers";
import { isThirdPartyRemoteTemplate } from "./remoteTemplate";
import type { C3Context } from "types";

type Overrides = Record<string, string>;

type PackageJsonWithOverrides = {
	[key: string]: unknown;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	overrides?: unknown;
	resolutions?: Overrides;
	pnpm?: { [key: string]: unknown; overrides?: Overrides };
};

// pnpm reads `overrides` from `pnpm-workspace.yaml` starting with this version.
// Older releases only read `package.json#pnpm.overrides`, and pnpm 11 no longer
// reads that field.
const PNPM_WORKSPACE_OVERRIDES_VERSION = "10.5.1";

/**
 * Built-in templates declare dependency overrides with npm's `overrides`
 * field. Rewrite them into the location that the package manager running C3
 * reads:
 *
 * - npm applies `overrides` as-is.
 * - Bun applies `overrides`, but resolves peer dependencies before it does so.
 *   A `vite` override is therefore also added as a direct dependency.
 * - Yarn reads `resolutions`.
 * - pnpm reads `pnpm-workspace.yaml`, or `package.json#pnpm.overrides` before
 *   version 10.5.1.
 *
 * Framework generators already target the package manager that runs them, and
 * third-party remote templates may use npm-only syntax such as `$name`
 * references, so their output is left untouched.
 *
 * @param ctx - The C3 context of the project being created
 */
export function writePackageManagerOverrides(ctx: C3Context): void {
	if (ctx.template.frameworkCli || isThirdPartyRemoteTemplate(ctx)) {
		return;
	}

	const { npm, version } = detectPackageManager();
	if (npm !== "bun" && npm !== "pnpm" && npm !== "yarn") {
		return;
	}

	const pkgJsonPath = join(ctx.project.path, "package.json");
	if (!existsSync(pkgJsonPath)) {
		return;
	}

	const pkgJson = readJSON(pkgJsonPath) as PackageJsonWithOverrides;
	const { overrides, ...rest } = pkgJson;
	if (!isFlatOverrides(overrides)) {
		return;
	}

	if (npm === "bun") {
		const viteOverride = overrides.vite;
		if (
			viteOverride === undefined ||
			pkgJson.dependencies?.vite !== undefined ||
			pkgJson.devDependencies?.vite !== undefined
		) {
			return;
		}
		writeJSON(pkgJsonPath, {
			...pkgJson,
			devDependencies: sortByKey({
				...pkgJson.devDependencies,
				vite: viteOverride,
			}),
		});
		return;
	}

	if (npm === "yarn") {
		writeJSON(pkgJsonPath, {
			...rest,
			resolutions: { ...overrides, ...rest.resolutions },
		});
		return;
	}

	if (semver.lt(version, PNPM_WORKSPACE_OVERRIDES_VERSION)) {
		writeJSON(pkgJsonPath, {
			...rest,
			pnpm: {
				...rest.pnpm,
				overrides: { ...overrides, ...rest.pnpm?.overrides },
			},
		});
		return;
	}

	const yamlPath = join(ctx.project.path, "pnpm-workspace.yaml");
	const original = existsSync(yamlPath) ? readFile(yamlPath) : "";
	if (/^overrides:/m.test(original)) {
		return;
	}
	writeFile(
		yamlPath,
		appendYamlBlock(original, [
			"overrides:",
			...Object.entries(overrides).map(
				([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`
			),
		])
	);
	writeJSON(pkgJsonPath, rest);
}

/**
 * Checks whether npm `overrides` only map package names to version specs.
 * Nested overrides cannot be expressed by the other package managers.
 *
 * @param value - The `overrides` field of a `package.json`
 * @returns Whether `value` is a non-empty map of package names to strings
 */
function isFlatOverrides(value: unknown): value is Overrides {
	return (
		typeof value === "object" &&
		value !== null &&
		Object.keys(value).length > 0 &&
		Object.values(value).every((entry) => typeof entry === "string")
	);
}

/**
 * Returns a copy of `record` with its keys in alphabetical order, matching how
 * package managers write dependency maps.
 *
 * @param record - The record to sort
 * @returns The sorted copy
 */
function sortByKey(record: Record<string, string>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(record).sort(([left], [right]) => left.localeCompare(right))
	);
}

/**
 * Appends top-level YAML entries to the contents of a YAML file, separated
 * from existing content by a blank line and using the file's line endings.
 *
 * @param original - The current contents of the file, or `""` for a new file
 * @param lines - The lines to append, without line endings
 * @returns The updated file contents, ending with a line ending
 */
export function appendYamlBlock(original: string, lines: string[]): string {
	const eol = original.includes("\r\n") ? "\r\n" : "\n";
	const block = [...lines, ""].join(eol);
	if (original === "") {
		return block;
	}
	return original.replace(/(\r?\n)*$/, eol + eol) + block;
}
