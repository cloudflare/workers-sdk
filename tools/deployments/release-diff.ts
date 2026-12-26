import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function readBlob(sha: string) {
	return execFileSync("git", ["cat-file", "blob", sha], {
		encoding: "utf8",
		maxBuffer: 8 * 1024 * 1024,
	});
}

function stableVersion(version: string) {
	assert(
		typeof version === "string" &&
			/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
		"Only stable versions may be approved automatically"
	);
	const parts = version.split(".").map(Number);
	assert(parts.every(Number.isSafeInteger), "Invalid package version");
	return parts;
}

function readVersionChange(
	base: string,
	before: string,
	after: string,
	path: string
) {
	const original = JSON.parse(readBlob(before)) as { version: string };
	const updated = JSON.parse(readBlob(after)) as { version: string };
	assert.deepStrictEqual(
		updated,
		{ ...original, version: updated.version },
		`Non-version edits in ${path}`
	);
	const [major, minor, patch] = stableVersion(original.version);
	const [nextMajor, nextMinor, nextPatch] = stableVersion(updated.version);
	const patchBump = nextMinor === minor && nextPatch === patch + 1;
	let minorBump = nextMinor === minor + 1 && nextPatch === 0;
	if (path === "packages/miniflare/package.json") {
		const workspace = readBlob(`${base}:pnpm-workspace.yaml`);
		const workerd = /^ {2}workerd: "\d+\.(\d+)\.\d+"$/m.exec(workspace);
		assert(
			workerd && nextMinor === Number(workerd[1]),
			"Miniflare must match workerd at the cutoff"
		);
		minorBump = nextMinor > minor && nextPatch === 0;
	}
	assert(
		major === nextMajor && (patchBump || minorBump),
		`Expected a patch or minor increase in ${path}`
	);
	return updated.version;
}

/** Checks the generated commit against its parent without executing any candidate code. */
export function verifyReleaseDiff(base: string, head: string) {
	assert(
		/^[a-f0-9]{40}$/.test(base) && /^[a-f0-9]{40}$/.test(head),
		"Expected full Git object IDs"
	);
	const entries = execFileSync(
		"git",
		[
			"diff-tree",
			"-r",
			"--raw",
			"--no-abbrev",
			"--no-renames",
			"--no-commit-id",
			"-z",
			base,
			head,
			"--",
		],
		{ encoding: "utf8" }
	).split("\0");
	const versions = new Map<string, string>();
	const notes = new Map<string, string>();
	let changesets = 0;
	for (let index = 0; index < entries.length - 1; index += 2) {
		const [oldMode, newMode, before, after, status] = entries[index].split(" ");
		const path = entries[index + 1];
		if (
			status === "D" &&
			oldMode === ":100644" &&
			/^\.changeset\/[\w-]+\.md$/.test(path) &&
			path !== ".changeset/README.md"
		) {
			changesets++;
			continue;
		}
		const match = /^packages\/([\w.-]+)\/(package\.json|CHANGELOG\.md)$/.exec(
			path
		);
		assert(
			match &&
				newMode === "100644" &&
				(oldMode === ":100644" || oldMode === ":000000"),
			`Unexpected release change: ${path}`
		);
		const [, directory, file] = match;
		if (file === "package.json") {
			assert.equal(status, "M", `Expected an existing manifest: ${path}`);
			versions.set(directory, readVersionChange(base, before, after, path));
		} else {
			const text = readBlob(after);
			const heading = /^(# [^\n]+\n\n)## ([^\n]+)\n/.exec(text);
			assert(heading, `Missing release heading in ${path}`);
			if (status === "M") {
				const original = readBlob(before);
				assert(
					original.startsWith(heading[1]) &&
						text.endsWith(original.slice(heading[1].length)),
					`Existing release notes changed in ${path}`
				);
			}
			notes.set(directory, heading[2]);
		}
	}
	assert(
		changesets > 0 && versions.size > 0,
		"Expected consumed changesets and version bumps"
	);
	assert.deepStrictEqual(
		notes,
		versions,
		"Changelogs must match all version bumps"
	);
	return { changesets, packages: versions.size };
}
