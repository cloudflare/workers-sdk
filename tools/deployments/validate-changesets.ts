import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseChangesetFile } from "@changesets/parse";
import { parse } from "semver";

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
	checkReleaseFlags(changesets, process.argv.slice(2));
}

/** Reports pending releases during preparation or enforces an empty candidate before publishing. */
export function checkReleaseFlags(changesets: ChangesetFile[], args: string[]) {
	if (args.includes("--require-empty") && changesets.length > 0) {
		throw new Error("The release candidate still contains pending changesets");
	}
	if (args.includes("--has-releases")) {
		const pending = changesets.some(
			({ contents }) => parseChangesetFile(contents).releases.length > 0
		);
		console.log(`pending=${pending}`);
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
					!(
						release.name === "create-cloudflare" &&
						file === "retire-create-cloudflare.md" &&
						parse(targetPackage?.version ?? "")?.major === 2
					) &&
					targetPackage?.["workers-sdk"]?.npmPrerelease === undefined &&
					!isPrereleaseGraduation(targetPackage?.version)
				) {
					errors.push(
						`Major version bumps are not allowed for package "${release.name}" in changeset at "${file}".`
					);
				}
			}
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
