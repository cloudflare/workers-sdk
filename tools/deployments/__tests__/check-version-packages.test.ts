import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { checkVersionPackages } from "../check-version-packages";

it("blocks a stale release in a merge group or on the Version Packages PR", ({
	expect,
	onTestFinished,
}) => {
	const cwd = mkdtempSync(join(tmpdir(), "sdk-version-packages-"));
	onTestFinished(() => {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
		rmSync(cwd, { recursive: true, force: true });
	});
	const git = (args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	git(["init", "--quiet"]);
	mkdirSync(join(cwd, ".changeset"));
	mkdirSync(join(cwd, "packages/cli"), { recursive: true });
	const write = (file: string, text: string) =>
		writeFileSync(join(cwd, file), text);
	write(".changeset/README.md", "# Changesets");
	write(".changeset/old.md", "Old change");
	write("packages/cli/package.json", '{"version":"0.1.0"}');
	git(["add", "."]);
	const base = git(["write-tree"]);
	const check = () => checkVersionPackages(base, cwd);

	// First-release preparation and ordinary reverts can leave pending changesets.
	write("packages/cli/package.json", '{"version":"0.0.0"}');
	write(".changeset/new.md", "A new change");
	expect(check).not.toThrow();
	rmSync(join(cwd, ".changeset/old.md"));
	expect(check).not.toThrow();

	write("packages/cli/CHANGELOG.md", "## 1.0.0");
	git(["add", "."]);
	expect(check).toThrow("Pending changesets: new.md");
	expect(() => checkVersionPackages("", cwd)).toThrow(
		"Pending changesets: new.md"
	);
	rmSync(join(cwd, ".changeset/new.md"));
	expect(check).not.toThrow();
});
