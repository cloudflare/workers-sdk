import { isAlias, isMap, isNode, isScalar, parseDocument } from "yaml";
import { transformFiles } from "../files";
import transformV3ToV4 from "./vitest-v3-to-v4";
import type { Codemod } from "../types";
import type { Node } from "yaml";

const OLD_PACKAGE = "@cloudflare/vitest-pool-workers";
const NEW_PACKAGE = "@cloudflare/vitest-plugin";
const V1_RANGE = "^1.0.0";
const SOURCE_PATTERNS = ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx,json,jsonc}"];
const WORKSPACE_YAML_PATTERNS = ["**/pnpm-workspace.yaml", "**/.yarnrc.yml"];
const PRESERVED_PROTOCOLS = /^(?:(?:workspace|catalog|link|file|npm):|\$)/;
// Yarn also writes a plain range as `npm:^0.16.0`. `npm:name@range` is an alias.
const NPM_RANGE = /^npm:(?:[\^~<>=*]|\d+(?:[.\s|]|$))/;
// `>zod` in `@cloudflare/vitest-pool-workers>zod`. After a space, `|` or `@`, `>` belongs to a version range.
const CHILD_SELECTOR = new RegExp(`${OLD_PACKAGE}.*(?<![ |@])>`);

/** Returns the v1 range while preserving package-manager protocol references. */
function getV1Specifier(specifier: string): string {
	if (NPM_RANGE.test(specifier)) {
		return `npm:${V1_RANGE}`;
	}
	// `$name` is the version that the project itself declares for `name`.
	if (specifier === `$${OLD_PACKAGE}`) {
		return `$${NEW_PACKAGE}`;
	}
	return PRESERVED_PROTOCOLS.test(specifier) ? specifier : V1_RANGE;
}

/** Renames a package selector and updates any plain version range it contains. */
function renamePackageSelector(selector: string): string {
	const packageIndex = selector.indexOf(OLD_PACKAGE);
	if (packageIndex === -1) {
		return selector;
	}
	const versionIndex = packageIndex + OLD_PACKAGE.length;
	return selector[versionIndex] === "@"
		? `${selector.slice(0, packageIndex)}${NEW_PACKAGE}@${getV1Specifier(selector.slice(versionIndex + 1))}`
		: selector.replaceAll(OLD_PACKAGE, NEW_PACKAGE);
}

/**
 * Recursively migrates package selectors and ranges in an override-style map.
 *
 * @returns Whether the map was changed.
 */
function renameVersionMap(value: unknown): boolean {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const entries = Object.entries(value);
	let changed = false;
	for (const [key, entryValue] of entries) {
		const renamedKey = renamePackageSelector(key);
		if (
			renamedKey !== key &&
			renamedKey in value &&
			typeof entryValue === "string"
		) {
			// Keep the version that is already set for the new package.
			delete (value as Record<string, unknown>)[key];
			changed = true;
			continue;
		}
		if (
			renamedKey !== key &&
			entryValue &&
			typeof entryValue === "object" &&
			!Array.isArray(entryValue) &&
			typeof (entryValue as Record<string, unknown>)["."] === "string"
		) {
			(entryValue as Record<string, string>)["."] = getV1Specifier(
				(entryValue as Record<string, string>)["."]
			);
			changed = true;
		}
		const renamedValue =
			renamedKey !== key && typeof entryValue === "string"
				? getV1Specifier(entryValue)
				: entryValue;
		changed = renameVersionMap(renamedValue) || changed;
		if (renamedKey !== key || renamedValue !== entryValue) {
			delete (value as Record<string, unknown>)[key];
			(value as Record<string, unknown>)[renamedKey] = renamedValue;
			changed = true;
		}
	}
	return changed;
}

/** Renames the Vitest package in the catalogs and overrides of a workspace YAML file, in place. */
function renameYamlEntries(source: string): string {
	// As text, so that the version `0.10` doesn't become the number 0.1.
	const document = parseDocument(source, { merge: true, schema: "failsafe" });
	const resolve = (node: unknown) =>
		isAlias(node) ? node.resolve(document) : node;
	const named = resolve(document.get("catalogs"));
	/** Returns the version that `catalog:` or `catalog:<name>` stands for in the old package's override. */
	const getCatalogRange = (reference: string) => {
		const name = reference.slice("catalog:".length).trim() || "default";
		const { catalog, catalogs } = document.toJS();
		return String((catalogs?.[name] ?? catalog)?.[OLD_PACKAGE] ?? reference);
	};
	const edits: { start: number; end: number; text: string }[] = [];
	const replaceNode = (
		{ range }: Node,
		text: string,
		quote = /["']/.exec(source[range?.[0] ?? 0])?.[0] ?? ""
	) => {
		if (range) {
			const [start, valueEnd] = range;
			const { length } = source.slice(start, valueEnd).trimEnd();
			edits.push({
				start,
				end: start + length,
				text: `${quote}${text}${quote}`,
			});
		}
	};
	// A set, because two catalogs can share one map through an alias.
	const maps = new Set(
		[
			document.get("catalog"),
			...(isMap(named) ? named.items.map((item) => item.value) : []),
			document.get("overrides"),
		].map(resolve)
	);
	for (const map of maps) {
		if (!isMap(map)) {
			continue;
		}
		const renamedKeys = new Set<string>();
		for (const { key, value } of map.items) {
			if (!isScalar(key) || !isNode(value)) {
				continue;
			}
			const selector = String(key.value);
			const renamed = renamePackageSelector(selector);
			const target = resolve(value);
			const range = isScalar(target) ? String(target.value) : "";
			// A version for a dependency of the old package may be too old for the new one, and `-` keeps the old package out of another package's dependencies.
			if (
				renamed === selector ||
				CHILD_SELECTOR.test(selector) ||
				range === "-"
			) {
				continue;
			}
			if (map.has(renamed) || renamedKeys.has(renamed)) {
				// The old key stays, because the new one would be a duplicate. It gets the version from its catalog entry, because that entry may be renamed.
				if (range.startsWith("catalog:")) {
					// A JSON string is valid YAML in every place, also if the version has a comma or a line break.
					replaceNode(value, JSON.stringify(getCatalogRange(range)), "");
				}
				continue;
			}
			renamedKeys.add(renamed);
			replaceNode(key, renamed);
			const v1Range = getV1Specifier(range);
			if (v1Range !== range) {
				replaceNode(value, v1Range);
			}
		}
	}

	// Edit from the end, so that the positions of earlier edits stay valid.
	return edits
		.sort((a, b) => b.start - a.start)
		.reduce(
			(text, edit) =>
				`${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`,
			source
		);
}

/** Renames the Vitest package and updates version-bearing package.json fields. */
function renamePackageDependency(source: string): string {
	let packageJson: {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
		peerDependencies?: Record<string, string>;
		optionalDependencies?: Record<string, string>;
		overrides?: Record<string, unknown>;
		resolutions?: Record<string, unknown>;
		pnpm?: {
			overrides?: Record<string, unknown>;
			packageExtensions?: Record<string, unknown>;
		};
		catalog?: Record<string, unknown>;
		catalogs?: Record<string, unknown>;
		workspaces?: {
			catalog?: Record<string, unknown>;
			catalogs?: Record<string, unknown>;
		};
	};
	try {
		packageJson = JSON.parse(source) as typeof packageJson;
	} catch {
		return source.replaceAll(OLD_PACKAGE, NEW_PACKAGE);
	}

	const dependencyGroups = [
		packageJson.dependencies,
		packageJson.devDependencies,
		packageJson.peerDependencies,
		packageJson.optionalDependencies,
	];
	const hasOldDeclaration = dependencyGroups.some(
		(dependencies) => dependencies && OLD_PACKAGE in dependencies
	);
	const hasNewDeclaration = dependencyGroups.some(
		(dependencies) => dependencies && NEW_PACKAGE in dependencies
	);
	if (hasOldDeclaration && hasNewDeclaration) {
		throw new Error(
			`Cannot migrate a package.json with conflicting ${OLD_PACKAGE} and ${NEW_PACKAGE} dependency declarations`
		);
	}

	let changed = false;
	for (const dependencies of dependencyGroups) {
		if (!dependencies || !(OLD_PACKAGE in dependencies)) {
			continue;
		}

		const entries = Object.entries(dependencies).map(([name, version]) =>
			name === OLD_PACKAGE
				? [NEW_PACKAGE, getV1Specifier(version)]
				: [name, version]
		);
		for (const key of Object.keys(dependencies)) {
			delete dependencies[key];
		}
		Object.assign(dependencies, Object.fromEntries(entries));
		changed = true;
	}
	for (const versionMap of [
		packageJson.overrides,
		packageJson.resolutions,
		packageJson.pnpm?.overrides,
		packageJson.pnpm?.packageExtensions,
		packageJson.catalog,
		packageJson.catalogs,
		packageJson.workspaces?.catalog,
		packageJson.workspaces?.catalogs,
	]) {
		changed = renameVersionMap(versionMap) || changed;
	}

	if (!changed) {
		return source.replaceAll(OLD_PACKAGE, NEW_PACKAGE);
	}

	const indent = source.match(/\n([\t ]+)"/)?.[1] ?? "\t";
	const trailingNewline = source.endsWith("\n") ? "\n" : "";
	// Re-serialise the rewritten dependency ranges, then sweep any remaining
	// textual references (scripts, `pnpm.overrides`, `resolutions`, custom config
	// keys) so nothing is left pointing at the removed package.
	return (
		JSON.stringify(packageJson, null, indent).replaceAll(
			OLD_PACKAGE,
			NEW_PACKAGE
		) + trailingNewline
	);
}

export const vitestCodemods: Codemod[] = [
	{
		name: "vitest:v3-to-v4",
		aliases: ["vitest v3 to v4"],
		description: "Migrate Workers Vitest configuration from Vitest v3 to v4",
		async run(context) {
			const changedFiles = await transformFiles(
				context,
				["**/vitest.config.{js,cjs,mjs,ts,cts,mts}"],
				(source) => transformV3ToV4(source)
			);
			return { changedFiles };
		},
	},
	{
		name: "vitest:pool-workers-to-vitest-plugin",
		aliases: ["vitest pool workers to vitest plugin", "vitest v1"],
		description: `Rename ${OLD_PACKAGE} to ${NEW_PACKAGE} v1`,
		async run(context) {
			const changedFiles = await transformFiles(
				context,
				[...SOURCE_PATTERNS, ...WORKSPACE_YAML_PATTERNS],
				(source, filePath) => {
					if (filePath.endsWith("package.json")) {
						return renamePackageDependency(source);
					}
					return /\.ya?ml$/.test(filePath)
						? renameYamlEntries(source)
						: source.replaceAll(OLD_PACKAGE, NEW_PACKAGE);
				}
			);
			return { changedFiles };
		},
	},
];
