import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it, vi } from "vitest";
import { removeDirSync } from "../../../packages/workers-utils/src/fs-helpers";
import {
	findDeployablePackageNames,
	getUpdatedPackages,
} from "../deploy-non-npm-packages";

it("reports a tagged private package to the non-npm deployment step", ({
	expect,
}) => {
	const cwd = mkdtempSync(join(tmpdir(), "changesets-release-handoff-"));
	const root = resolve(__dirname, "../../..");
	const name = "@cloudflare/quick-edit";
	const version = "1.2.3";
	try {
		const workspace = join(cwd, "workspace");
		const remote = join(cwd, "remote.git");
		const git = (args: string[]) =>
			execFileSync("git", args, {
				cwd: workspace,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			}).trim();
		mkdirSync(join(workspace, "packages/quick-edit"), { recursive: true });
		mkdirSync(join(workspace, ".changeset"));
		writeFileSync(
			join(workspace, "package.json"),
			JSON.stringify({ name: "workspace", private: true })
		);
		writeFileSync(
			join(workspace, "pnpm-workspace.yaml"),
			"packages:\n  - 'packages/*'\n"
		);
		writeFileSync(
			join(workspace, "packages/quick-edit/package.json"),
			JSON.stringify({ name, version, private: true })
		);
		writeFileSync(
			join(workspace, ".changeset/config.json"),
			readFileSync(join(root, ".changeset/config.json"))
		);
		git(["init", "--bare", remote]);
		git(["init"]);
		git(["config", "user.name", "Changesets Test"]);
		git(["config", "user.email", "changesets@example.com"]);
		git(["remote", "add", "origin", remote]);
		git([
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"--allow-empty",
			"-m",
			"Release snapshot",
		]);
		const output = join(cwd, "changesets.ndjson");
		function runGitTag(report: string) {
			execFileSync(
				process.execPath,
				[join(root, "node_modules/@changesets/cli/bin.js"), "git-tag"],
				{
					cwd: workspace,
					env: { ...process.env, CHANGESETS_OUTPUT: report },
					stdio: ["ignore", "pipe", "pipe"],
				}
			);
		}
		runGitTag(output);
		const events: { packageName: string; tag: string }[] = readFileSync(
			output,
			"utf8"
		)
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(events).toMatchObject([
			{ packageName: name, tag: `${name}@${version}` },
		]);
		expect(git(["rev-parse", `refs/tags/${name}@${version}^{commit}`])).toBe(
			git(["rev-parse", "HEAD"])
		);
		vi.stubEnv(
			"PUBLISHED_PACKAGES",
			JSON.stringify(
				events.map(({ packageName }) => ({ name: packageName, version }))
			)
		);
		const deployableNames = findDeployablePackageNames();
		expect(
			getUpdatedPackages().filter((pkg) => deployableNames.has(pkg.name))
		).toEqual([{ name, version }]);

		const releaseTag = `${name}@${version}`;
		git(["push", "origin", `refs/tags/${releaseTag}`]);
		git(["tag", "--delete", releaseTag]);
		const retryOutput = join(cwd, "retry.ndjson");
		writeFileSync(retryOutput, "");
		runGitTag(retryOutput);
		expect(readFileSync(retryOutput, "utf8").trim()).toBe("");
	} finally {
		vi.unstubAllEnvs();
		removeDirSync(cwd);
	}
});
