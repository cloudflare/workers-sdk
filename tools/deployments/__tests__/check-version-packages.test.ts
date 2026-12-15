import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { checkVersionPackages } from "../check-version-packages";

it("rejects a Version Packages candidate that leaves another PR's changeset pending", ({
	expect,
	onTestFinished,
}) => {
	const cwd = mkdtempSync(join(tmpdir(), "sdk-version-packages-"));
	onTestFinished(() => {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
		rmSync(cwd, { recursive: true, force: true });
	});
	const changesets = join(cwd, ".changeset");
	const first = join(changesets, "old.md");
	const extra = join(changesets, "new-fix.md");
	mkdirSync(changesets);
	writeFileSync(join(changesets, "README.md"), "# Changesets");
	writeFileSync(join(changesets, "config.json"), "{}");
	writeFileSync(first, '---\n"wrangler": minor\n---\n\nOld change\n');
	for (const name of ["wrangler", "miniflare"]) {
		const dir = join(cwd, "packages", name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ name, version: "1.0.0" })
		);
	}
	const git = (args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	git(["init", "--quiet"]);
	git(["add", "."]);
	const base = git(["write-tree"]);
	const check = () => checkVersionPackages(base, cwd);

	// Ordinary PRs can add changesets, update dependencies and revert changes.
	writeFileSync(extra, '---\n"miniflare": patch\n---\n\nA fix\n');
	writeFileSync(
		join(cwd, "packages/miniflare/package.json"),
		JSON.stringify({
			name: "miniflare",
			version: "1.0.0",
			dependencies: { foo: "2" },
		})
	);
	expect(check).not.toThrow();
	rmSync(first);
	expect(check).not.toThrow();

	// The combined tree has a release bump but only the old changeset was consumed.
	writeFileSync(
		join(cwd, "packages/wrangler/package.json"),
		JSON.stringify({ name: "wrangler", version: "1.1.0" })
	);
	expect(check).toThrow("Pending changesets: new-fix.md");
	rmSync(extra);
	expect(check).not.toThrow();
});

it("requires an explicit merge base", ({ expect }) => {
	expect(() => checkVersionPackages(undefined, process.cwd())).toThrow(
		"base SHA"
	);
});
