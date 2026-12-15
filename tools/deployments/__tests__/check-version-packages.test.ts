import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { includesVersionPackages } from "../check-version-packages";

it("requires a version change and its new changelog heading in the same package", ({
	expect,
	onTestFinished,
}) => {
	const cwd = mkdtempSync(join(tmpdir(), "sdk-version-packages-"));
	onTestFinished(() => {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
		rmSync(cwd, { recursive: true, force: true });
	});
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	const write = (file: string, text: string) =>
		writeFileSync(join(cwd, file), text);
	function commit(message: string) {
		git("add", ".");
		git("commit", "-qm", message);
	}
	git("init", "--quiet");
	git("config", "user.name", "Release Test");
	git("config", "user.email", "release@example.com");
	mkdirSync(join(cwd, ".changeset"));
	write(".changeset/old.md", "Released fix");
	for (const pkg of ["cli", "runtime"]) {
		mkdirSync(join(cwd, "packages", pkg), { recursive: true });
		write(`packages/${pkg}/package.json`, '{"version":"0.1.0"}');
		write(`packages/${pkg}/CHANGELOG.md`, "## 0.1.0\n");
	}
	commit("Base");
	const base = git("rev-parse", "HEAD");

	rmSync(join(cwd, ".changeset/old.md"));
	write("packages/runtime/CHANGELOG.md", "## 0.1.1\n");
	commit("Clean up a published hotfix");
	expect(includesVersionPackages(base, cwd)).toBe(false);

	write("packages/cli/package.json", '{"version":"0.0.0"}');
	write(".changeset/new.md", "Prepare the first release");
	commit("Reset the CLI for its first release");
	expect(includesVersionPackages(base, cwd)).toBe(false);

	write("packages/cli/package.json", '{"version":"0.1.1"}');
	commit("Only the other package has a matching heading");
	expect(includesVersionPackages(base, cwd)).toBe(false);

	write("packages/cli/CHANGELOG.md", "## 0.1.1\n\n## 0.1.0\n");
	commit("Version Packages");
	expect(includesVersionPackages(base, cwd)).toBe(true);
	write(".changeset/later.md", "A later PR in the group");
	commit("Another PR");
	expect(includesVersionPackages(base, cwd)).toBe(true);
});
