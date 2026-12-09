import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseChangesetFile } from "@changesets/parse";
import { parse } from "semver";

const CONVENTIONAL_COMMIT_PREFIX =
	/^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([^)]*\))?!?:\s/;
// Markers that open a blockquote, or a list item, at the start of a line.
const QUOTE_MARKERS = /^(?: {0,3}>[ \t]?)+/;
const LIST_MARKER = /^ *(?:[-*+]|\d{1,9}[.)]) +/;

if (import.meta.main) {
	const packages = findPackages();
	const changesets = readChangesets(
		resolve(import.meta.dirname, "../../.changeset")
	);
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
			const changeset = parseChangesetFile(contents);
			if (changeset.metadata !== undefined) {
				errors.push(
					`Changeset frontmatter metadata ("_") is not supported by the release workflow at "${file}". Put attribution overrides in the changeset body instead.`
				);
			}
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
					// `@cloudflare/runtime-types` v1 is its first stable release, which
					// needs a one-off major bump from 0.x.
					!(
						release.name === "@cloudflare/runtime-types" &&
						parse(targetPackage?.version ?? "")?.major === 0
					) &&
					targetPackage?.["workers-sdk"]?.npmPrerelease === undefined &&
					!isPrereleaseGraduation(targetPackage?.version)
				) {
					errors.push(
						`Major version bumps are not allowed for package "${release.name}" in changeset at "${file}".`
					);
				}
			}
			errors.push(...validateChangesetSummary(file, changeset.summary));
		} catch (e) {
			if (e instanceof Error) {
				errors.push(`${e.message}\nIn changeset at "${file}".`);
			} else {
				throw e;
			}
		}
	});
	return errors;
}

/**
 * Whether a major bump of this version only releases its stable version. A
 * major bump turns an `x.0.0` prerelease into `x.0.0` rather than the next
 * major, so it can't release an unintended major version.
 */
function isPrereleaseGraduation(version: string | undefined): boolean {
	const parsed = version === undefined ? null : parse(version);
	return (
		parsed !== null &&
		parsed.prerelease.length > 0 &&
		parsed.minor === 0 &&
		parsed.patch === 0
	);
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

	// This is a line scanner, not a Markdown parser. It tracks just enough block
	// structure (quotes, lists, fences and indented code) to tell headings and
	// TOML examples apart from text that only looks like them.
	let fence: { marker: string; quoted: boolean; toml: boolean } | undefined;
	// The column at which the enclosing list item's content starts.
	let listColumn: number | undefined;
	// The paragraph that most recently introduced a code block.
	let paragraph = "";
	let paragraphEnded = false;
	let previous = { isParagraph: false, quoteDepth: 0, text: "" };
	// A table starts at its delimiter row and lasts until a blank line.
	let inTable = false;

	function reportToml() {
		errors.push(
			`The changeset at "${file}" shows Wrangler configuration as \`wrangler.toml\`. Use \`wrangler.json\` instead.`
		);
	}

	for (const rawLine of lines) {
		const quotePrefix = QUOTE_MARKERS.exec(rawLine)?.[0] ?? "";
		let quoteDepth = quotePrefix.split(">").length - 1;
		const line = rawLine.slice(quotePrefix.length).replace(/\t/g, "    ");
		const indent = line.length - line.trimStart().length;

		if (fence !== undefined && (!fence.quoted || quoteDepth > 0)) {
			// Everything inside a fence is literal, so only its own quote prefix
			// has been removed. Lists and quotes shown in the example stay put.
			const content = fence.quoted ? line : rawLine.replace(/\t/g, "    ");
			const closer = /^ *(`{3,}|~{3,}) *$/.exec(content);
			const closerIndent = content.length - content.trimStart().length;
			if (
				closer?.[1].startsWith(fence.marker) &&
				closerIndent < (listColumn ?? 0) + 4
			) {
				fence = undefined;
				paragraph = "";
			} else if (fence.toml) {
				// A first line that is only a filename comment identifies the
				// block too. A later mention of the file does not.
				if (/^\s*#\s*(?:\S*\/)?wrangler\.toml\s*$/i.test(content)) {
					reportToml();
				}
				fence.toml = false;
			}
			continue;
		}
		// A quoted fence ends with its quote, even without a closing line.
		fence = undefined;

		// Four spaces beyond the enclosing block make a line literal code,
		// whatever markers or hashes it holds.
		const isLiteral = line.trim() !== "" && indent >= (listColumn ?? 0) + 4;
		if (isLiteral) {
			previous = { isParagraph: false, quoteDepth, text: "" };
			continue;
		}

		const listMarker = LIST_MARKER.exec(line)?.[0];
		if (listMarker !== undefined) {
			listColumn = listMarker.length;
		} else if (line.trim() !== "" && indent === 0) {
			// A list lasts until a line that is neither an item nor indented.
			listColumn = undefined;
		}
		let text = line.slice(listMarker?.length ?? 0).trim();
		// A list item can open a quote on its first line.
		const itemQuote = listMarker && /^(?:>[ \t]?)+/.exec(text)?.[0];
		if (itemQuote) {
			quoteDepth += itemQuote.split(">").length - 1;
			text = text.slice(itemQuote.length).trim();
		}

		const fenceMatch = /^(`{3,}|~{3,})\s*(\S*)/.exec(text);
		if (fenceMatch) {
			// A fence's language does not say which file it shows, and other
			// TOML files are legitimate examples. Only report a block that the
			// changeset itself names as Wrangler configuration.
			const isToml = fenceMatch[2].toLowerCase() === "toml";
			const isNamed = /wrangler\.toml/i.test(`${paragraph} ${text}`);
			if (isToml && isNamed) {
				reportToml();
			}
			fence = {
				marker: fenceMatch[1],
				quoted: quoteDepth > 0,
				toml: isToml && !isNamed,
			};
			previous = { isParagraph: false, quoteDepth, text: "" };
			continue;
		}

		if (text === "") {
			inTable = false;
		} else if (text.includes("|") && /^[|:\- ]*-[|:\- ]*$/.test(text)) {
			inTable = true;
		}

		// A paragraph line underlined with `=` or `-` is an h1 or h2, at the
		// same quote depth only: a deeper or shallower line is a new block.
		const isUnderline = listMarker === undefined && /^(?:=+|-+)$/.test(text);
		const heading =
			isUnderline && previous.isParagraph && previous.quoteDepth === quoteDepth
				? previous.text
				: /^#{1,3}(?:\s|$)/.test(text)
					? text
					: undefined;
		if (heading !== undefined) {
			errors.push(
				`The changeset at "${file}" uses an h1, h2, or h3 heading ("${heading}"). The changelog uses h3 for its own sections, so use h4 or smaller.`
			);
		}

		if (text === "") {
			paragraphEnded = true;
		} else {
			// A new list item starts a new introduction, as a blank line does.
			const isNewParagraph = paragraphEnded || listMarker !== undefined;
			paragraph = isNewParagraph ? text : `${paragraph} ${text}`;
			paragraphEnded = false;
		}
		previous = {
			// List items, headings, rules and table rows are not paragraph text,
			// so a line of dashes after one is a rule and not an underline.
			isParagraph:
				text !== "" &&
				listMarker === undefined &&
				!isUnderline &&
				!inTable &&
				!/^#{1,6}(?:\s|$)/.test(text),
			quoteDepth,
			text,
		};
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
	const packagesDirectory = resolve(import.meta.dirname, "../../packages");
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
	version?: string;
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
