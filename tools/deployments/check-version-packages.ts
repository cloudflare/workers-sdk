import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { readChangesets } from "./validate-changesets.ts";

if (import.meta.main) {
	checkVersionPackages(process.argv[2] ?? "", process.cwd());
}

/** A queue ref names only the last PR. Look for a changelog update and
 * consumed changesets anywhere in the combined diff. */
export function checkVersionPackages(base: string, cwd: string) {
	if (base) {
		if (!/^[0-9a-f]{40}$/.test(base)) {
			throw new Error("Expected the merge group's base SHA");
		}
		const changes = execFileSync(
			"git",
			[
				"diff",
				"--name-status",
				"--no-renames",
				base,
				"--",
				".changeset",
				":(glob)packages/*/CHANGELOG.md",
			],
			{ cwd, encoding: "utf8" }
		);
		if (
			!/^[AM]\tpackages\//m.test(changes) ||
			!/^D\t\.changeset\/[^/\n]+\.md$/m.test(changes)
		) {
			return;
		}
	}

	const pending = readChangesets(resolve(cwd, ".changeset"));
	if (pending.length) {
		throw new Error(
			`Version Packages would skip publishing. Wait for Handle Changesets to refresh it. Pending changesets: ${pending.map(({ file }) => file).join(", ")}`
		);
	}
}
