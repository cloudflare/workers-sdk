import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readChangesets } from "./validate-changesets.ts";

if (import.meta.main) {
	checkVersionPackages(process.argv[2], process.cwd());
}

/**
 * A merge group can include several PRs, and its ref doesn't identify them all.
 * Check the combined tree for a release version change against the event's base.
 * With a changeset left over, Handle Changesets would prepare another version PR
 * instead of publishing the versions we just merged.
 */
export function checkVersionPackages(base: string | undefined, cwd: string) {
	if (!base || !/^[0-9a-f]{40}$/.test(base)) {
		throw new Error("Expected the merge candidate's base SHA");
	}

	const manifests = execFileSync(
		"git",
		[
			"diff",
			"--no-renames",
			"--diff-filter=M",
			"--name-only",
			"-z",
			base,
			"--",
			":(glob)packages/*/package.json",
		],
		{ cwd, encoding: "utf8" }
	)
		.split("\0")
		.filter(Boolean);
	const releasing = manifests.some((path) => {
		const before = execFileSync("git", ["show", `${base}:${path}`], {
			cwd,
			encoding: "utf8",
		});
		const after = readFileSync(resolve(cwd, path), "utf8");
		return JSON.parse(before).version !== JSON.parse(after).version;
	});
	if (!releasing) {
		return;
	}

	const pending = readChangesets(resolve(cwd, ".changeset"));
	if (pending.length > 0) {
		throw new Error(
			`Version Packages would skip publishing. Wait for Handle Changesets to refresh the PR, then retry. Pending changesets: ${pending.map(({ file }) => file).join(", ")}`
		);
	}
}
