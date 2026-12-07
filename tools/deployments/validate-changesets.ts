import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import parseChangeset from "@changesets/parse";

const CONVENTIONAL_COMMIT_PREFIX =
	/^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([^)]*\))?!?:\s/;
// Markers that open a blockquote or a list item at the start of a line.
const CONTAINER_MARKERS = /^\s*(?:>\s?|(?:[-*+]|\d+[.)])\s+)+/;
const LIST_MARKER = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s/;

if (require.main === module) {
	const packages = findPackages();
	const changesets = readChangesets(resolve(__dirname, "../../.changeset"));
	const errors = validateChangesets(packages, changesets);
	if (errors.length > 0) {
		console.error("Validation errors in changesets:");
		for (const error of errors) {
			console.error("- ", error);
		}
		process.exit(1);
	}
}

export function validateChangesets(
	packages: Map<string, PackageJSON>,
	changesets: ChangesetFile[]
) {
	const errors: string[] = [];
	for (const pkg of packages.values()) {
		const config = pkg["workers-sdk"]?.npmPrerelease;
		if (config === undefined) {
			continue;
		}
		if (
			typeof config !== "object" ||
			config === null ||
			Array.isArray(config)
		) {
			errors.push(
				`Invalid workers-sdk.npmPrerelease config for package "${pkg.name}".`
			);
			continue;
		}
		if (
			typeof config.tag !== "string" ||
			config.tag === "latest" ||
			!/^[A-Za-z][0-9A-Za-z-]*$/.test(config.tag)
		) {
			errors.push(`Invalid npmPrerelease tag for package "${pkg.name}".`);
		}
		if (typeof config.numbered !== "boolean") {
			errors.push(
				`Invalid npmPrerelease numbered value for package "${pkg.name}".`
			);
		}
	}
	changesets.map(({ file, contents }) => {
		try {
			const changeset = parseChangeset(contents);
			for (const release of changeset.releases) {
				const targetPackage = packages.get(release.name);
				if (!targetPackage) {
					errors.push(
						`Unknown package name "${release.name}" in changeset at "${file}".`
					);
				}

				if (
					release.type === "major" &&
					targetPackage?.private !== true &&
					// `@cloudflare/vitest-plugin` v1 is the rename of
					// `@cloudflare/vitest-pool-workers`, which needs a one-off major bump.
					release.name !== "@cloudflare/vitest-plugin" &&
					targetPackage?.["workers-sdk"]?.npmPrerelease === undefined
				) {
					errors.push(
						`Major version bumps are not allowed for package "${release.name}" in changeset at "${file}".`
					);
				}
				if (!["major", "minor", "patch", "none"].includes(release.type)) {
					errors.push(
						`Invalid type "${release.type}" for package "${release.name}" in changeset at "${file}".`
					);
				}
			}
			errors.push(...validateChangesetSummary(file, changeset.summary));
		} catch (e) {
			if (e instanceof Error) {
				errors.push(e.toString() + `at file "${file}"`);
			} else {
				throw e;
			}
		}
	});
	return errors;
}

/**
 * Check a changeset's description against the formatting rules in
 * `.changeset/README.md` that can be decided from its text alone.
 *
 * @param file The changeset's file name, used in error messages.
 * @param summary The changeset's description, without its front matter.
 * @returns A message for each rule the description breaks.
 */
export function validateChangesetSummary(
	file: string,
	summary: string
): string[] {
	const errors: string[] = [];
	const lines = summary.split("\n");

	const title = lines.find((line) => line.trim() !== "") ?? "";
	if (CONVENTIONAL_COMMIT_PREFIX.test(title)) {
		errors.push(
			`The title of the changeset at "${file}" starts with a commit type prefix. Describe the change in plain words instead.`
		);
	}

	let fence: string | undefined;
	let previousProse = "";
	let previousIsParagraph = false;
	let inList = false;
	for (const rawLine of lines) {
		// Blockquote and list markers belong to the enclosing block, so a fence
		// or heading that follows one is still a fence or heading.
		const line = rawLine.replace(CONTAINER_MARKERS, "");
		const hasMarker = line !== rawLine;
		const text = line.trimStart();
		// A list lasts until a line that is neither an item nor indented.
		if (fence === undefined && LIST_MARKER.test(rawLine)) {
			inList = true;
		} else if (fence === undefined && text !== "" && line === text) {
			inList = false;
		}
		// Outside a list, four leading spaces make a line literal code, which
		// can hold fence markers and hashes without meaning either.
		const isLiteral = !inList && /^(?: {4}|\t)/.test(line);

		const fenceMatch = isLiteral ? null : /^(`{3,}|~{3,})\s*(\S*)/.exec(text);
		if (fenceMatch) {
			if (fence === undefined) {
				fence = fenceMatch[1];
				// A fence's language does not say which file it shows, and other
				// TOML files are legitimate examples. Only report a block that the
				// changeset itself names as Wrangler configuration.
				if (
					fenceMatch[2].toLowerCase() === "toml" &&
					/wrangler\.toml/i.test(`${previousProse} ${line}`)
				) {
					errors.push(
						`The changeset at "${file}" shows Wrangler configuration as \`wrangler.toml\`. Use \`wrangler.json\` instead.`
					);
				}
			} else if (fenceMatch[1].startsWith(fence) && fenceMatch[2] === "") {
				fence = undefined;
			}
			previousIsParagraph = false;
			continue;
		}
		if (fence !== undefined) {
			continue;
		}

		// A paragraph line underlined with `=` or `-` is an h1 or h2.
		const isUnderline = !isLiteral && !hasMarker && /^(?:=+|-+)\s*$/.test(text);
		const heading =
			isUnderline && previousIsParagraph
				? previousProse.trim()
				: !isLiteral && /^#{1,3}(?:\s|$)/.test(text)
					? text.trim()
					: undefined;
		if (heading !== undefined) {
			errors.push(
				`The changeset at "${file}" uses an h1, h2, or h3 heading ("${heading}"). The changelog uses h3 for its own sections, so use h4 or smaller.`
			);
		}
		previousIsParagraph =
			text !== "" &&
			!isLiteral &&
			!hasMarker &&
			!isUnderline &&
			!/^(?:#{1,6}(?:\s|$)|\|)/.test(text);
		if (text !== "") {
			previousProse = line;
		}
	}
	return errors;
}

export function readChangesets(changesetDir: string): ChangesetFile[] {
	return readdirSync(changesetDir)
		.filter(
			(file) =>
				!file.startsWith(".") && file.endsWith(".md") && file !== "README.md"
		)
		.map((file) => ({
			file,
			contents: readFileSync(resolve(changesetDir, file), "utf-8"),
		}));
}

/**
 * Look for all the packages (under the top-level "packages" directory of the monorepo) that can have changesets.
 *
 * This is determined by the package containing a package.json that is public or
 * is marked as `"private": true` and has a `deploy` script.
 */
export function findPackages(): Map<string, PackageJSON> {
	const packagesDirectory = resolve(__dirname, "../../packages");
	const allPackageDirectories = readdirSync(packagesDirectory).map((p) =>
		resolve(packagesDirectory, p)
	);
	const allPackages: PackageJSON[] = [];
	for (const dir of allPackageDirectories) {
		try {
			allPackages.push(
				JSON.parse(readFileSync(resolve(dir, "package.json"), "utf-8"))
			);
		} catch {
			// Do nothing
		}
	}
	const deployablePackages = new Map<string, PackageJSON>();
	for (const pkg of allPackages) {
		if (!pkg.private || pkg.scripts?.deploy !== undefined) {
			deployablePackages.set(pkg.name, pkg);
		}
	}
	return deployablePackages;
}

export type ChangesetFile = {
	file: string;
	contents: string;
};

export type PackageJSON = {
	name: string;
	private?: boolean;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	scripts?: Record<string, unknown>;
	"workers-sdk"?: {
		deploy?: boolean;
		prerelease?: boolean;
		npmPrerelease?: {
			tag?: unknown;
			numbered?: unknown;
		};
	};
};
