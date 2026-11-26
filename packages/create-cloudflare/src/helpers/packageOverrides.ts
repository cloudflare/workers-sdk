import { existsSync } from "node:fs";
import { join } from "node:path";
import { readFile, readJSON, writeFile, writeJSON } from "./files";
import { detectPackageManager } from "./packageManagers";
import type { C3Context } from "types";

type Overrides = Record<string, string>;

/**
 * Templates declare dependency overrides with npm's `overrides` field, which
 * npm and Bun apply. pnpm reads overrides from `pnpm-workspace.yaml` and Yarn
 * reads `resolutions`, so move the entries there for those package managers.
 * Framework generators already target the package manager that runs them, so
 * their output is left untouched.
 */
export const writePackageManagerOverrides = (ctx: C3Context) => {
	if (ctx.template.frameworkCli) {
		return;
	}

	const { npm } = detectPackageManager();
	if (npm !== "pnpm" && npm !== "yarn") {
		return;
	}

	const pkgJsonPath = join(ctx.project.path, "package.json");
	if (!existsSync(pkgJsonPath)) {
		return;
	}

	const { overrides, ...pkgJson } = readJSON(pkgJsonPath) as {
		overrides?: unknown;
		resolutions?: Overrides;
	};
	if (!isFlatOverrides(overrides)) {
		return;
	}

	if (npm === "yarn") {
		writeJSON(pkgJsonPath, {
			...pkgJson,
			resolutions: { ...overrides, ...pkgJson.resolutions },
		});
		return;
	}

	const yamlPath = join(ctx.project.path, "pnpm-workspace.yaml");
	const original = existsSync(yamlPath) ? readFile(yamlPath) : "";
	if (/^overrides:/m.test(original)) {
		return;
	}
	writeFile(yamlPath, appendPnpmOverrides(original, overrides));
	writeJSON(pkgJsonPath, pkgJson);
};

const isFlatOverrides = (value: unknown): value is Overrides =>
	typeof value === "object" &&
	value !== null &&
	Object.keys(value).length > 0 &&
	Object.values(value).every((entry) => typeof entry === "string");

/** Exported for unit testing. */
export const appendPnpmOverrides = (
	original: string,
	overrides: Overrides
): string => {
	const eol = original.includes("\r\n") ? "\r\n" : "\n";
	const block = [
		"overrides:",
		...Object.entries(overrides).map(
			([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`
		),
		"",
	].join(eol);
	if (original === "") {
		return block;
	}
	return original.replace(/(\r?\n)*$/, eol + eol) + block;
};
