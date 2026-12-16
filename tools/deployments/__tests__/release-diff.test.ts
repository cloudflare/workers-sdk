import { execFileSync } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { runInTempDir } from "../../../packages/workers-utils/src/test-helpers/run-in-tmp";
import { verifyReleaseDiff } from "../release-diff";

const changeset = ".changeset/next-fix.md";
const manifest = "packages/example/package.json";
const changelog = "packages/example/CHANGELOG.md";
const notes = "# example\n\n## 1.0.0\n\nFirst release.\n";
const updatedNotes =
	"# example\n\n## 1.0.1\n\nFix.\n\n## 1.0.0\n\nFirst release.\n";

function writeTree() {
	execFileSync("git", ["add", "--all"]);
	return execFileSync("git", ["write-tree"], { encoding: "utf8" }).trim();
}

function prepare(existing = true) {
	execFileSync("git", ["init", "--quiet"]);
	mkdirSync(".changeset");
	mkdirSync("packages/example", { recursive: true });
	writeFileSync(changeset, '---\n"example": patch\n---\nFix.\n');
	writeFileSync(
		manifest,
		JSON.stringify({ name: "example", version: "1.0.0" })
	);
	if (existing) {
		writeFileSync(changelog, notes);
	}
	const base = writeTree();
	unlinkSync(changeset);
	writeFileSync(
		manifest,
		JSON.stringify({ name: "example", version: "1.0.1" })
	);
	writeFileSync(changelog, updatedNotes);
	return base;
}

describe("release diff", () => {
	runInTempDir();

	it.for([true, false])(
		"matches a version bump to its changelog (existing: %s)",
		(existing, { expect }) => {
			const base = prepare(existing);
			expect(verifyReleaseDiff(base, writeTree())).toEqual({
				changesets: 1,
				packages: 1,
			});
		}
	);

	it("accepts a single minor bump with the patch reset", ({ expect }) => {
		const base = prepare();
		writeFileSync(
			manifest,
			JSON.stringify({ name: "example", version: "1.1.0" })
		);
		writeFileSync(changelog, updatedNotes.replace("1.0.1", "1.1.0"));
		expect(verifyReleaseDiff(base, writeTree()).packages).toBe(1);
	});

	it.for(["5.20261210.0", "5.20261211.0", "5.20261210.1"])(
		"checks Miniflare %s against workerd at the cutoff",
		(version, { expect }) => {
			execFileSync("git", ["init", "--quiet"]);
			mkdirSync(".changeset");
			mkdirSync("packages/miniflare", { recursive: true });
			writeFileSync(changeset, '---\n"miniflare": minor\n---\nUpdate.\n');
			writeFileSync(
				"pnpm-workspace.yaml",
				'catalog:\n  workerd: "1.20261210.1"\n'
			);
			const file = "packages/miniflare/package.json";
			writeFileSync(
				file,
				JSON.stringify({ name: "miniflare", version: "5.20261208.1" })
			);
			const base = writeTree();
			unlinkSync(changeset);
			writeFileSync(file, JSON.stringify({ name: "miniflare", version }));
			writeFileSync(
				"packages/miniflare/CHANGELOG.md",
				`# miniflare\n\n## ${version}\n\nUpdate.\n`
			);
			const head = writeTree();
			if (version === "5.20261210.0") {
				expect(verifyReleaseDiff(base, head).packages).toBe(1);
			} else {
				expect(() => verifyReleaseDiff(base, head)).toThrow(
					/match workerd|patch or minor/
				);
			}
		}
	);

	it.for([
		"1.0.0",
		"1.0.2",
		"1.1.1",
		"1.5.0",
		"1.5.99",
		"0.9.0",
		"2.0.0",
		"1.0.1-rc.1",
		"invalid",
	])('reserves version "%s" for a maintainer', (version, { expect }) => {
		const base = prepare();
		writeFileSync(manifest, JSON.stringify({ name: "example", version }));
		writeFileSync(changelog, updatedNotes.replace("1.0.1", version));
		expect(() => verifyReleaseDiff(base, writeTree())).toThrow(
			version === "1.0.0" ? /version bumps/ : /stable versions|patch or minor/
		);
	});

	it.for([
		["packages/example/index.ts", "export {};"],
		["pnpm-lock.yaml", "lockfileVersion: 9"],
		[".changeset/README.md", "New instructions"],
		[changeset, "Edit instead of consuming"],
		[
			manifest,
			JSON.stringify({
				name: "example",
				version: "1.0.1",
				scripts: { postinstall: "changed" },
			}),
		],
		[changelog, updatedNotes.replace("1.0.1", "1.0.2")],
		[changelog, updatedNotes.replace("First release.", "Edited release.")],
	])("does not approve unexpected edits in %s", ([path, text], { expect }) => {
		const base = prepare();
		writeFileSync(path, text);
		expect(() => verifyReleaseDiff(base, writeTree())).toThrow();
	});

	it("requires a changed changelog for each changed package", ({ expect }) => {
		const base = prepare();
		writeFileSync(changelog, notes);
		expect(() => verifyReleaseDiff(base, writeTree())).toThrow(
			"Changelogs must match"
		);
	});
});
