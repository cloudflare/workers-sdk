import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import { readChangesets } from "./validate-changesets.ts";
import type { PackageJSON } from "./validate-changesets.ts";

/**
 * A queue ref names only the last PR. Check the combined tree for a version
 * change with matching release notes in the same package. Either change
 * alone can be a first-release reset or cleanup after a hotfix.
 */
export function includesVersionPackages(base: string, cwd = process.cwd()) {
	if (!/^[0-9a-f]{40}$/.test(base)) {
		throw new Error("Expected the merge group's base SHA");
	}
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" });
	const manifests = git(
		"diff",
		"--no-renames",
		"--diff-filter=M",
		"--name-only",
		"-z",
		base,
		"HEAD",
		"--",
		":(glob)packages/*/package.json"
	);
	return manifests
		.split("\0")
		.filter(Boolean)
		.some((path) => {
			const version = (ref: string) =>
				(JSON.parse(git("show", `${ref}:${path}`)) as PackageJSON).version;
			const next = version("HEAD");
			if (!next || next === version(base)) {
				return false;
			}
			const changelog = posix.join(posix.dirname(path), "CHANGELOG.md");
			const diff = git("diff", "--unified=0", base, "HEAD", "--", changelog);
			return diff.split(/\r?\n/).includes(`+## ${next}`);
		});
}

if (import.meta.main) {
	// Only merge groups pass a base. The PR trigger already checks the branch.
	const base = process.argv[2];
	const pending = readChangesets(".changeset");
	if (pending.length && (!base || includesVersionPackages(base))) {
		throw new Error(
			`Version Packages would skip publishing. Wait for Handle Changesets to refresh it. Pending changesets: ${pending.map(({ file }) => file).join(", ")}`
		);
	}
}
