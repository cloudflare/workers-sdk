import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { getEventListeners } from "node:events";
import {
	chmod,
	mkdir,
	readFile,
	readdir,
	stat,
	writeFile,
} from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";
import {
	assertGitAvailable,
	assertSupportedGitVersion,
	GitClient,
	GitInvalidInputError,
	parseCatFileBatch,
	gitEnvironment,
	runGit,
} from "../../../src/plugins/artifacts/git-client";
import { useTmp } from "../../test-shared";

const exec = promisify(execFile);

function git(args: string[], cwd?: string, extraEnv: NodeJS.ProcessEnv = {}) {
	return exec("git", args, {
		cwd,
		env: {
			...gitEnvironment(),
			...extraEnv,
			GIT_AUTHOR_NAME: "Miniflare",
			GIT_AUTHOR_EMAIL: "miniflare@example.com",
			GIT_COMMITTER_NAME: "Miniflare",
			GIT_COMMITTER_EMAIL: "miniflare@example.com",
		},
	});
}

test("failed Git spawns release the sidecar shutdown listener", async ({
	expect,
}) => {
	const emptyPath = await useTmp();
	const previousPath = process.env.PATH;
	const shutdown = new AbortController();
	process.env.PATH = emptyPath;
	try {
		await expect(
			runGit(["--version"], { signal: shutdown.signal })
		).rejects.toMatchObject({
			code: "ENOENT",
		});
		await new Promise((resolve) => setImmediate(resolve));
		expect(
			getEventListeners(shutdown.signal, "abort").filter(
				(listener) => listener.name === "stop"
			)
		).toHaveLength(0);
	} finally {
		process.env.PATH = previousPath;
	}
});

test("Git subprocesses do not inherit Cloudflare or host credentials", ({
	expect,
}) => {
	const env = gitEnvironment({
		PATH: "/usr/bin",
		CLOUDFLARE_API_TOKEN: "production-secret",
		GIT_CONFIG_GLOBAL: "/home/user/.gitconfig",
		HOME: "/home/user",
		GIT_CONFIG_PARAMETERS: "'credential.helper=unsafe'",
		GIT_ASKPASS: "/home/user/askpass",
		GITHUB_TOKEN: "github-secret",
	});
	expect(env.PATH).toBe("/usr/bin");
	expect(env.CLOUDFLARE_API_TOKEN).toBeUndefined();
	expect(env.GIT_CONFIG_PARAMETERS).toBeUndefined();
	expect(env.GIT_ASKPASS).toBeUndefined();
	expect(env.GITHUB_TOKEN).toBeUndefined();
	expect(env.GIT_CONFIG_VALUE_0).toBe("");
	expect(env.GIT_CONFIG_COUNT).toBe("1");
	expect(env.HOME).toContain("miniflare-artifacts-home-");
	expect(env.HOME).not.toBe("/home/user");
	if (process.platform === "win32") {
		expect(env.GIT_CONFIG_GLOBAL).toContain("miniflare-artifacts-empty-");
	} else {
		expect(env.GIT_CONFIG_GLOBAL).toBe(devNull);
	}
});

test("Git version check accepts 2.32 and vendor versions, but rejects older Git", ({
	expect,
}) => {
	for (const output of [
		"git version 2.32.0",
		"git version 2.32.0.windows.1",
		"git version 2.39.5 (Apple Git-154)",
		"git version 3.0.0",
	]) {
		expect(() => assertSupportedGitVersion(output)).not.toThrow();
	}
	for (const output of [
		"git version 2.31.99",
		"git version 1.99.0",
		"not a Git version",
	]) {
		expect(() => assertSupportedGitVersion(output)).toThrow(
			/requires Git 2\.32 or newer.*Upgrade Git/
		);
	}
});

test.skipIf(process.platform === "win32")(
	"Git check suggests an upgrade before starting any repository operation",
	async ({ expect }) => {
		const root = await useTmp();
		const fakeGit = path.join(root, "git");
		await writeFile(fakeGit, "#!/bin/sh\nprintf 'git version 2.31.99\\n'\n");
		await chmod(fakeGit, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = root;
		try {
			await expect(assertGitAvailable()).rejects.toThrow(
				/requires Git 2\.32 or newer.*Found git version 2\.31\.99.*Upgrade Git.*restart/i
			);
		} finally {
			process.env.PATH = previousPath;
		}
	}
);

test("Git client imports, reads and forks a local repository", async ({
	expect,
}) => {
	const directory = await useTmp();
	const source = path.join(directory, "source");
	await git(["init", "--initial-branch=main", source]);
	await writeFile(path.join(source, "hello.txt"), "hello artifacts\n");
	await git(["add", "."], source);
	await git(["commit", "-m", "fixture"], source);

	// The public binding accepts HTTPS; file:// tests native Git without network access.
	const imported = new GitClient(path.join(directory, "imported.git"));
	await imported.importFrom(pathToFileURL(source).href, "main", 1);
	await imported.configure("local-generation");
	expect(await imported.generation()).toBe("local-generation");
	expect((await imported.state()).defaultBranch).toBe("main");
	expect((await imported.readFile("main", "hello.txt"))?.data).toBe(
		Buffer.from("hello artifacts\n").toString("base64")
	);
	const commit = (await imported.log())[0];
	if (!commit) {
		throw new Error("Imported repository is missing its commit");
	}
	expect(commit.message).toBe("fixture");
	expect((await imported.readCommit(commit.hash))?.hash).toBe(commit.hash);
	expect(await imported.readTree(commit.treeHash)).toMatchObject([
		{ name: "hello.txt", mode: "100644", type: "blob" },
	]);
	await git(["tag", "-a", "v1", "-m", "release"], imported.repository);
	const tag = (
		await git(["rev-parse", "refs/tags/v1"], imported.repository)
	).stdout.trim();
	expect(await imported.readCommit(tag)).toBeNull();
	await expect(imported.readTree(tag)).rejects.toThrow(GitInvalidInputError);
	expect(await imported.readBlob(tag)).toBeNull();
	const blob = (
		await git(["rev-parse", "HEAD:hello.txt"], source)
	).stdout.trim();
	expect((await imported.readBlob(blob))?.data).toBe(
		Buffer.from("hello artifacts\n").toString("base64")
	);
	expect(
		(await git(["-C", imported.repository, "remote"], directory)).stdout
	).toBe("");

	const forked = new GitClient(path.join(directory, "forked.git"));
	await forked.forkFrom(imported, "main", true);
	expect((await forked.state()).refs["refs/heads/main"]).toBe(commit.hash);
});

test("Git fork only creates an empty target for a valid unborn source branch", async ({
	expect,
}) => {
	const directory = await useTmp();
	const source = new GitClient(path.join(directory, "source.git"));
	const target = new GitClient(path.join(directory, "fork.git"));
	await expect(target.forkFrom(source, "main", true)).rejects.toThrow(
		"Git fork source is not a repository"
	);
	await expect(stat(target.repository)).rejects.toMatchObject({
		code: "ENOENT",
	});

	await source.init("main");
	await expect(target.forkFrom(source, "typo", true)).rejects.toThrow(
		"Git fork source branch does not exist"
	);
	await expect(target.forkFrom(source, "main~1", true)).rejects.toThrow(
		"Git fork source branch is invalid"
	);
	await target.forkFrom(source, "main", true);
	expect(await target.state()).toEqual({ defaultBranch: "main", refs: {} });
});

test("Git state and forks keep the branch when a tag has the same name", async ({
	expect,
}) => {
	const directory = await useTmp();
	const sourcePath = path.join(directory, "source");
	await git(["init", "--initial-branch=main", sourcePath]);
	const source = new GitClient(sourcePath);
	await writeFile(path.join(sourcePath, "README"), "first\n");
	await git(["add", "README"], sourcePath);
	await git(["commit", "-m", "first"], sourcePath);
	const commit = (await git(["rev-parse", "HEAD"], sourcePath)).stdout.trim();
	await git(["tag", "main", commit], sourcePath);
	expect((await source.state()).defaultBranch).toBe("main");
	const target = new GitClient(path.join(directory, "fork.git"));
	await target.forkFrom(source, (await source.state()).defaultBranch, true);
	expect((await target.state()).refs["refs/heads/main"]).toBe(commit);
});

test("Git import accepts a native local repository path", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const source = path.join(workspace, "source.git");
	const target = path.join(workspace, "local.git");
	await git(["init", "--bare", source]);
	await new GitClient(target).importFrom(source);
	expect((await stat(target)).isDirectory()).toBe(true);
	expect((await git(["remote"], target)).stdout).toBe("");
});

test.skipIf(process.platform !== "win32")(
	"Git import accepts a Windows drive-relative repository path",
	async ({ expect }) => {
		const workspace = await useTmp();
		const source = path.join(workspace, "source.git");
		const target = path.join(workspace, "target.git");
		await git(["init", "--bare", source]);
		const previousDirectory = process.cwd();
		process.chdir(workspace);
		try {
			const driveRelative = `${path.parse(workspace).root[0]}:source.git`;
			await new GitClient(target).importFrom(driveRelative);
			expect((await stat(target)).isDirectory()).toBe(true);
		} finally {
			process.chdir(previousDirectory);
		}
	}
);

test("Git import honors depth for a native local path", async ({ expect }) => {
	const workspace = await useTmp();
	const source = path.join(workspace, "source");
	const target = path.join(workspace, "shallow.git");
	await git(["init", "--initial-branch=main", source]);
	for (const version of [1, 2, 3]) {
		await writeFile(path.join(source, "README"), `version ${version}\n`);
		await git(["add", "README"], source);
		await git(["commit", "-m", `version ${version}`], source);
	}
	await new GitClient(target).importFrom(source, "main", 1);
	expect(
		(await git(["rev-list", "--count", "HEAD"], target)).stdout.trim()
	).toBe("1");
	expect(
		(await git(["rev-parse", "--is-shallow-repository"], target)).stdout.trim()
	).toBe("true");
});

test("Git import rejects invalid depths without leaving staging files", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const client = new GitClient(path.join(workspace, "target.git"));
	for (const depth of [0, -1, 1.5, Number.NaN]) {
		await expect(
			client.importFrom(path.join(workspace, "source.git"), "main", depth)
		).rejects.toThrow("Git import depth must be a positive integer");
	}
	expect(await readdir(workspace)).toEqual([]);
});

test("Git import rejects remote-ext commands before invoking Git", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const marker = path.join(workspace, "must-not-run");
	const client = new GitClient(path.join(workspace, "target.git"));
	await expect(
		client.importFrom(`ext::sh -c 'touch ${marker}'`)
	).rejects.toThrow("Git import protocol ext is not supported");
	await expect(client.importFrom(`other::touch ${marker}`)).rejects.toThrow(
		"Git import remote helpers are not supported"
	);
	await expect(
		client.importFrom("custom://example.invalid/repo")
	).rejects.toThrow("Git import protocol is not supported");
	await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
	expect(
		(await readdir(workspace)).filter((name) => name.startsWith(".artifacts-"))
	).toEqual([]);
});

test.skipIf(process.platform === "win32")(
	"Git import staging supports a long target component",
	async ({ expect }) => {
		const workspace = await useTmp();
		const source = path.join(workspace, "source.git");
		const target = path.join(workspace, "r".repeat(250));
		await git(["init", "--bare", source]);
		await new GitClient(target).importFrom(source);
		expect((await stat(target)).isDirectory()).toBe(true);
	}
);

test("failed imports discard partial clones without exposing URL credentials", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "failed.git");
	const client = new GitClient(repository);
	const url = "https://reader:example-password@127.0.0.1:1/missing.git";
	let failure: unknown;
	try {
		await client.importFrom(url);
	} catch (error) {
		failure = error;
	}
	expect(String(failure)).toMatch(/Git import failed.*source URL/);
	expect(String(failure)).not.toContain("example-password");
	expect(String(failure)).not.toContain(url);
	await expect(stat(repository)).rejects.toMatchObject({ code: "ENOENT" });
});

test.skipIf(process.platform === "win32")(
	"a failed partial clone removes only its staging directory",
	async ({ expect }) => {
		const workspace = await useTmp();
		const target = path.join(workspace, "target.git");
		const stagedMarker = path.join(workspace, "staged-clone");
		const bin = path.join(workspace, "bin");
		await mkdir(bin);
		const wrapper = path.join(bin, "git");
		await writeFile(
			wrapper,
			`#!/bin/sh\nfor target do :; done\nmkdir -p "$target"\nprintf 'partial clone\\n' > "$target/config"\nprintf '%s' "$target" > '${stagedMarker}'\nprintf 'fatal: simulated clone failure\\n' >&2\nexit 1\n`
		);
		await chmod(wrapper, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = `${bin}:${previousPath}`;
		try {
			await expect(
				new GitClient(target).importFrom("https://example.invalid/repo.git")
			).rejects.toThrow("Git import failed");
			const staged = await readFile(stagedMarker, "utf8");
			expect(staged).toContain(path.join(workspace, ".artifacts-import-"));
			await expect(stat(staged)).rejects.toMatchObject({ code: "ENOENT" });
			expect((await readdir(workspace)).sort()).toEqual([
				"bin",
				"staged-clone",
			]);
			await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
		} finally {
			process.env.PATH = previousPath;
		}
	}
);

test("failed imports never remove a pre-existing target", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "existing.git");
	await mkdir(repository);
	const marker = path.join(repository, "keep.txt");
	await writeFile(marker, "keep me\n");
	await expect(
		new GitClient(repository).importFrom("https://127.0.0.1:1/missing.git")
	).rejects.toThrow("Git import target already exists");
	expect(await readFile(marker, "utf8")).toBe("keep me\n");
});

test.skipIf(process.platform === "win32")(
	"a concurrent repository is never removed by failed import cleanup",
	async ({ expect }) => {
		const workspace = await useTmp();
		const source = path.join(workspace, "source.git");
		const target = path.join(workspace, "target.git");
		const marker = path.join(target, "keep.txt");
		const ready = path.join(workspace, "clone-ready");
		const release = path.join(workspace, "clone-release");
		const bin = path.join(workspace, "bin");
		await git(["init", "--bare", source]);
		await mkdir(bin);
		const realGit = (await exec("which", ["git"])).stdout.trim();
		const wrapper = path.join(bin, "git");
		await writeFile(
			wrapper,
			`#!/bin/sh\ncase " $* " in\n  *" clone "*)\n    printf ready > '${ready}'\n    while [ ! -f '${release}' ]; do sleep 0.02; done\n    ;;\nesac\nexec '${realGit}' "$@"\n`
		);
		await chmod(wrapper, 0o755);

		const previousPath = process.env.PATH;
		process.env.PATH = `${bin}:${previousPath}`;
		const importing = new GitClient(target).importFrom(
			pathToFileURL(source).href
		);
		try {
			for (let attempt = 0; attempt < 250; attempt++) {
				if ((await readdir(workspace)).includes("clone-ready")) {
					break;
				}
				await delay(20);
			}
			expect(await readFile(ready, "utf8")).toBe("ready");
			await expect(
				new GitClient(target).importFrom(pathToFileURL(source).href)
			).rejects.toThrow(
				"Another local process is creating this Git repository"
			);
			await mkdir(target);
			await writeFile(marker, "keep me\n");
			await writeFile(release, "continue");
			await expect(importing).rejects.toThrow(
				"Git import target already exists"
			);
			expect(await readFile(marker, "utf8")).toBe("keep me\n");
			const remaining = await readdir(workspace);
			expect(
				remaining.some((name) => name.startsWith(".artifacts-import-"))
			).toBe(false);
			expect(
				remaining.some((name) => name.startsWith(".artifacts-create-"))
			).toBe(false);
		} finally {
			await writeFile(release, "continue");
			await importing.catch(() => {});
			process.env.PATH = previousPath;
		}
	}
);

test.skipIf(process.platform === "win32")(
	"Git clone sanitizes HTTPS credentials and rejects SSH sources",
	async ({ expect }) => {
		const workspace = await useTmp();
		const bin = path.join(workspace, "bin");
		const cloneArgs = path.join(workspace, "clone-args");
		const configKey = path.join(workspace, "authorization-key");
		const configValue = path.join(workspace, "authorization-value");
		await mkdir(bin);
		const realGit = (await exec("which", ["git"])).stdout.trim();
		const wrapper = path.join(bin, "git");
		await writeFile(
			wrapper,
			`#!/bin/sh\nprintf '%s' "$*" > '${cloneArgs}'\nprintf '%s' "$GIT_CONFIG_KEY_1" > '${configKey}'\nprintf '%s' "$GIT_CONFIG_VALUE_1" > '${configValue}'\nexec '${realGit}' "$@"\n`
		);
		await chmod(wrapper, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = `${bin}:${previousPath}`;
		try {
			await expect(
				new GitClient(path.join(workspace, "failed.git")).importFrom(
					"https://reader:credential-canary@127.0.0.1:1/missing.git"
				)
			).rejects.toThrow("Git import failed");
			const args = await readFile(cloneArgs, "utf8");
			expect(args).toContain("https://127.0.0.1:1/missing.git");
			expect(args).not.toContain("credential-canary");
			expect(args).toContain("protocol.ssh.allow=never");
			expect(await readFile(configKey, "utf8")).toBe(
				"http.https://127.0.0.1:1/.extraHeader"
			);
			expect(await readFile(configValue, "utf8")).toBe(
				`Authorization: Basic ${Buffer.from("reader:credential-canary").toString("base64")}`
			);
			for (const url of [
				"git@example.invalid:team/repo.git",
				"example.invalid:team/repo.git",
				"ssh://git@example.invalid/team/repo.git",
				"git+ssh://git@example.invalid/team/repo.git",
			]) {
				await expect(
					new GitClient(path.join(workspace, "ssh.git")).importFrom(url)
				).rejects.toThrow("Git import SSH sources are not supported");
				expect(await readFile(cloneArgs, "utf8")).toBe(args);
			}
			expect(await readFile(configKey, "utf8")).toBe(
				"http.https://127.0.0.1:1/.extraHeader"
			);
		} finally {
			process.env.PATH = previousPath;
		}
	}
);

test("failed Git imports clean their target and hide URL credentials", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "failed.git");
	let failure: unknown;
	try {
		await new GitClient(repository).importFrom(
			"https://reader:credential-canary@127.0.0.1:1/missing.git"
		);
	} catch (error) {
		failure = error;
	}
	expect(failure).toBeInstanceOf(Error);
	expect(String(failure)).toContain("Git import failed");
	expect(String(failure)).not.toContain("credential-canary");
	await expect(stat(repository)).rejects.toMatchObject({ code: "ENOENT" });
});

test("Git readFile uses literal paths and the matched blob hash", async ({
	expect,
}) => {
	const directory = await useTmp();
	const repository = path.join(directory, "files");
	await git(["init", "--initial-branch=main", repository]);
	const files: [string, string][] = [
		["README", "plain\n"],
		["[README", "bracket\n"],
	];
	// Windows cannot create a filename beginning with ':'. The bracket case
	// still exercises literal pathspec matching there.
	if (process.platform !== "win32") {
		files.push([":README", "colon\n"]);
	}
	for (const [name, content] of files) {
		await writeFile(path.join(repository, name), content);
	}
	await git(["add", "-A"], repository);
	await git(["commit", "-m", "literal filenames"], repository);
	const client = new GitClient(repository);
	for (const [name, content] of files) {
		expect((await client.readFile("HEAD", name))?.data).toBe(
			Buffer.from(content).toString("base64")
		);
	}
});

test("Git log rejects invalid pagination before starting a history read", async ({
	expect,
}) => {
	const client = new GitClient(path.join(await useTmp(), "empty.git"));
	await client.init("main");
	for (const limit of [-1, 0, 1001, 1.5, Number.POSITIVE_INFINITY]) {
		await expect(client.log("HEAD", limit)).rejects.toThrow(
			/Git log limit must be an integer between 1 and 1000/
		);
	}
	for (const offset of [-1, 1.5, Number.POSITIVE_INFINITY]) {
		await expect(client.log("HEAD", 1, offset)).rejects.toThrow(
			/Git log offset must be a non-negative integer/
		);
	}
});

test("Git commands override repository-local hooksPath configuration", async ({
	expect,
}) => {
	const root = await useTmp();
	const target = path.join(root, "target.git");
	const hooks = path.join(root, "host-hooks");
	await new GitClient(target).init("main");
	await git(["-C", target, "config", "core.hooksPath", hooks]);
	const result = await runGit([
		"-C",
		target,
		"config",
		"--get",
		"core.hooksPath",
	]);
	const effective = result.stdout.toString().trim();
	expect(effective).toContain("miniflare-artifacts-no-hooks-");
	expect(effective).not.toBe(hooks);
});

test("Git client reads pre-1970 commit timestamps", async ({ expect }) => {
	const directory = await useTmp();
	const repository = path.join(directory, "history");
	await git(["init", "--initial-branch=main", repository]);
	const tree = (await git(["write-tree"], repository)).stdout.trim();
	const commitFile = path.join(directory, "negative-date-commit");
	await writeFile(
		commitFile,
		`tree ${tree}\nauthor Ada <ada@example.test> -1 +0000\ncommitter Ada <ada@example.test> -1 +0000\n\nbefore epoch\n`
	);
	// Git's object writer rejects negative dates by default, but readers must
	// still accept existing commit objects with those header values.
	const hash = (
		await git(
			["hash-object", "--literally", "-t", "commit", "-w", commitFile],
			repository
		)
	).stdout.trim();
	await git(["update-ref", "refs/heads/main", hash], repository);
	const client = new GitClient(repository);
	expect(await client.readCommit(hash)).toMatchObject({
		authoredAt: -1,
		committedAt: -1,
	});
	expect(await client.log()).toMatchObject([{ hash, authoredAt: -1 }]);
});

test("Git reads HEAD and short branch/tag names but not qualified refs or revision expressions", async ({
	expect,
}) => {
	const root = await useTmp();
	const source = path.join(root, "source");
	await git(["init", "--initial-branch=main", source]);
	await writeFile(path.join(source, "README"), "first\n");
	await git(["add", "README"], source);
	await git(["commit", "-m", "first"], source);
	await writeFile(path.join(source, "README"), "second\n");
	await git(["add", "README"], source);
	await git(["commit", "-m", "second"], source);
	await git(["tag", "release"], source);
	const client = new GitClient(path.join(root, "imported.git"));
	await client.importFrom(pathToFileURL(source).href);
	for (const ref of ["main", "HEAD", "release"]) {
		expect((await client.readFile(ref, "README"))?.data).toBe(
			Buffer.from("second\n").toString("base64")
		);
		expect((await client.log(ref))[0]?.message).toBe("second");
	}
	// Production treats qualified refs as short names (refs/heads/refs/heads/...)
	// and rejects revision expressions, so both resolve to nothing.
	for (const ref of [
		"refs/heads/main",
		"refs/tags/release",
		"main~1",
		"main^{commit}",
		"refs/heads/main~1",
	]) {
		expect(await client.readFile(ref, "README")).toBeNull();
		expect(await client.log(ref)).toEqual([]);
		expect(await client.readTreeAtPath({ ref })).toBeNull();
	}
});

test("Git log follows the first-parent chain through merges", async ({
	expect,
}) => {
	const directory = await useTmp();
	const repository = path.join(directory, "merged");
	await git(["init", "--initial-branch=main", repository]);
	await writeFile(path.join(repository, "base.txt"), "base\n");
	await git(["add", "."], repository);
	await git(["commit", "-m", "base"], repository);
	await git(["checkout", "-b", "feature"], repository);
	await writeFile(path.join(repository, "feature.txt"), "feature\n");
	await git(["add", "."], repository);
	await git(["commit", "-m", "feature"], repository);
	const feature = (await git(["rev-parse", "HEAD"], repository)).stdout.trim();
	await git(["checkout", "main"], repository);
	await writeFile(path.join(repository, "main.txt"), "main\n");
	await git(["add", "."], repository);
	await git(["commit", "-m", "main"], repository);
	await git(["merge", "--no-ff", "-m", "merge", "feature"], repository);
	const expected = (
		await git(["rev-list", "--first-parent", "HEAD"], repository)
	).stdout
		.trim()
		.split("\n");
	const history = await new GitClient(repository).log();
	expect(history.map((commit) => commit.hash)).toEqual(expected);
	expect(history.map((commit) => commit.hash)).not.toContain(feature);
});

test("parseCatFileBatch reads objects byte-exactly, including missing ones", ({
	expect,
}) => {
	const commit = "tree t\nauthor a\n\nLine one\n\nLine \u00e9\n";
	const bytes = Buffer.from(commit);
	const objects = parseCatFileBatch(
		Buffer.concat([
			Buffer.from(`${"a".repeat(40)} commit ${bytes.length}\n`),
			bytes,
			Buffer.from(`\n${"b".repeat(40)} missing\n`),
		])
	);
	expect(objects).toHaveLength(2);
	expect(objects[0]).toMatchObject({ hash: "a".repeat(40), type: "commit" });
	expect(Buffer.from(objects[0]?.content ?? []).toString()).toBe(commit);
	expect(objects[1]).toMatchObject({ hash: "b".repeat(40), type: "missing" });
});

test("parseCatFileBatch rejects truncated objects", ({ expect }) => {
	expect(() =>
		parseCatFileBatch(Buffer.from(`${"a".repeat(40)} commit 99\nshort\n`))
	).toThrow("Truncated");
});

test("readTree(hash) resolves commit SHAs and rejects blobs/tags; readCommit(hash) returns null on non-commits", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "repo");
	await git(["init", "--initial-branch=main", repository]);
	await writeFile(path.join(repository, "hello.txt"), "hello\n");
	await git(["add", "."], repository);
	await git(["commit", "-m", "initial"], repository);
	await git(["tag", "-a", "v1.0.0", "-m", "release"], repository);

	const commitHash = (
		await git(["rev-parse", "HEAD"], repository)
	).stdout.trim();
	const treeHash = (
		await git(["rev-parse", "HEAD^{tree}"], repository)
	).stdout.trim();
	const blobHash = (
		await git(["rev-parse", "HEAD:hello.txt"], repository)
	).stdout.trim();
	const tagHash = (
		await git(["rev-parse", "refs/tags/v1.0.0"], repository)
	).stdout.trim();

	const client = new GitClient(repository);
	const fromTree = await client.readTree(treeHash);
	const fromCommit = await client.readTree(commitHash);
	expect(fromCommit).toEqual(fromTree);
	expect(fromTree).toEqual([
		{ name: "hello.txt", mode: "100644", hash: blobHash, type: "blob" },
	]);

	await expect(client.readTree(blobHash)).rejects.toThrow(GitInvalidInputError);
	await expect(client.readTree(tagHash)).rejects.toThrow(GitInvalidInputError);

	expect(await client.readCommit(commitHash)).toMatchObject({
		hash: commitHash,
		treeHash,
	});
	expect(await client.readCommit(treeHash)).toBeNull();
	expect(await client.readCommit(blobHash)).toBeNull();
	expect(await client.readCommit(tagHash)).toBeNull();
});

test("readTreeAtPath lists paths, supports recursion, maxDepth, blob sizes, and pinned cursor pagination", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "repo");
	await git(["init", "--initial-branch=main", repository]);
	await mkdir(path.join(repository, "dir", "sub", "deep"), { recursive: true });
	await writeFile(path.join(repository, "dir-extra.txt"), "extra");
	await writeFile(path.join(repository, "dir", "a.txt"), "aaa");
	await writeFile(path.join(repository, "dir", "sub", "b.txt"), "bbbb");
	await writeFile(
		path.join(repository, "dir", "sub", "deep", "c.txt"),
		"ccccc"
	);
	await writeFile(path.join(repository, "z.txt"), "z");
	await git(["add", "."], repository);
	await git(["commit", "-m", "initial"], repository);

	const client = new GitClient(repository);
	const root = await client.readTreeAtPath();
	expect(root).not.toBeNull();
	expect(root?.path).toBe("");
	expect(root?.truncated).toBe(false);
	expect(root?.entries.map((e) => [e.path, e.type, e.size])).toEqual([
		["dir-extra.txt", "blob", 5],
		["dir", "tree", undefined],
		["z.txt", "blob", 1],
	]);

	// Path normalization & subtree lookup
	const sub = await client.readTreeAtPath({ path: "/dir/./sub/" });
	expect(sub?.path).toBe("dir/sub");
	expect(sub?.entries.map((e) => e.path)).toEqual(["b.txt", "deep"]);

	// File path & missing path return null; traversal throws GitInvalidInputError
	expect(await client.readTreeAtPath({ path: "z.txt" })).toBeNull();
	expect(await client.readTreeAtPath({ path: "missing" })).toBeNull();
	await expect(client.readTreeAtPath({ path: "../secret" })).rejects.toThrow(
		GitInvalidInputError
	);

	// Recursive with maxDepth truncation
	const limitedDepth = await client.readTreeAtPath({
		recursive: true,
		maxDepth: 2,
	});
	expect(limitedDepth?.truncated).toBe(true);
	expect(limitedDepth?.cursor).toBeUndefined();
	expect(limitedDepth?.entries.map((e) => e.path)).toEqual([
		"dir-extra.txt",
		"dir",
		"dir/a.txt",
		"dir/sub",
		"z.txt",
	]);

	// Full recursive pagination with limit=2 across Git tree order (dir-extra.txt before dir/)
	const collected: string[] = [];
	let cursor: string | undefined;
	let pinnedTreeHash: string | undefined;
	let pageCount = 0;
	do {
		const page = await client.readTreeAtPath({
			ref: "main",
			recursive: true,
			limit: 2,
			...(cursor ? { cursor } : {}),
		});
		expect(page).not.toBeNull();
		if (pageCount === 0) {
			pinnedTreeHash = page?.treeHash;
			// Advance main while paginating to confirm cursor stays pinned to original tree
			await writeFile(path.join(repository, "later.txt"), "later");
			await git(["add", "later.txt"], repository);
			await git(["commit", "-m", "second"], repository);
		}
		expect(page?.treeHash).toBe(pinnedTreeHash);
		collected.push(...(page?.entries.map((e) => e.path) ?? []));
		cursor = page?.cursor;
		pageCount += 1;
	} while (cursor);

	expect(collected).toEqual([
		"dir-extra.txt",
		"dir",
		"dir/a.txt",
		"dir/sub",
		"dir/sub/b.txt",
		"dir/sub/deep",
		"dir/sub/deep/c.txt",
		"z.txt",
	]);

	// Mismatched cursor context is rejected
	const firstPage = await client.readTreeAtPath({
		ref: "main",
		recursive: true,
		limit: 1,
	});
	expect(firstPage?.cursor).toBeDefined();
	await expect(
		client.readTreeAtPath({
			ref: "main",
			recursive: false,
			limit: 1,
			cursor: firstPage?.cursor,
		})
	).rejects.toThrow(GitInvalidInputError);
});

test("listRefs returns HEAD, classifies branches/tags/other, peels annotated commit tags, filters and paginates", async ({
	expect,
}) => {
	const repository = path.join(await useTmp(), "repo");
	await git(["init", "--initial-branch=main", repository]);
	const client = new GitClient(repository);

	// Unborn repo
	expect(await client.listRefs()).toEqual({
		head: { target: "refs/heads/main", hash: null },
		refs: [],
	});

	await writeFile(path.join(repository, "README.md"), "hello\n");
	await git(["add", "."], repository);
	await git(["commit", "-m", "initial"], repository);
	const commitHash = (
		await git(["rev-parse", "HEAD"], repository)
	).stdout.trim();
	const blobHash = (
		await git(["rev-parse", "HEAD:README.md"], repository)
	).stdout.trim();

	await git(["branch", "feature"], repository);
	await git(["tag", "v1.0.0-light", commitHash], repository);
	await git(["tag", "-a", "v1.0.0-ann", "-m", "annotated"], repository);
	await git(["tag", "-a", "blob-tag", "-m", "blob tag", blobHash], repository);
	await git(["update-ref", "refs/custom/one", commitHash], repository);

	const annTagHash = (
		await git(["rev-parse", "refs/tags/v1.0.0-ann"], repository)
	).stdout.trim();
	const blobTagHash = (
		await git(["rev-parse", "refs/tags/blob-tag"], repository)
	).stdout.trim();

	const all = await client.listRefs();
	expect(all.head).toEqual({ target: "refs/heads/main", hash: commitHash });
	expect(all.cursor).toBeUndefined();
	expect(all.refs).toEqual([
		{
			name: "refs/custom/one",
			shortName: "refs/custom/one",
			kind: "other",
			hash: commitHash,
		},
		{
			name: "refs/heads/feature",
			shortName: "feature",
			kind: "branch",
			hash: commitHash,
		},
		{
			name: "refs/heads/main",
			shortName: "main",
			kind: "branch",
			hash: commitHash,
		},
		{
			name: "refs/tags/blob-tag",
			shortName: "blob-tag",
			kind: "tag",
			hash: blobTagHash,
		},
		{
			name: "refs/tags/v1.0.0-ann",
			shortName: "v1.0.0-ann",
			kind: "tag",
			hash: annTagHash,
			peeledHash: commitHash,
		},
		{
			name: "refs/tags/v1.0.0-light",
			shortName: "v1.0.0-light",
			kind: "tag",
			hash: commitHash,
		},
	]);

	// Prefix filtering + pagination
	const page1 = await client.listRefs({ prefix: "refs/tags/", limit: 2 });
	expect(page1.refs.map((r) => r.shortName)).toEqual([
		"blob-tag",
		"v1.0.0-ann",
	]);
	expect(page1.cursor).toBeDefined();

	const page2 = await client.listRefs({
		prefix: "refs/tags/",
		limit: 2,
		cursor: page1.cursor,
	});
	expect(page2.refs.map((r) => r.shortName)).toEqual(["v1.0.0-light"]);
	expect(page2.cursor).toBeUndefined();

	// Partial release prefixes ending in "." or ".lock" are valid prefix filters
	const releasePrefix = await client.listRefs({ prefix: "refs/tags/v1." });
	expect(releasePrefix.refs.map((r) => r.shortName)).toEqual([
		"v1.0.0-ann",
		"v1.0.0-light",
	]);

	// Prefix mismatch & invalid prefix rejected
	await expect(
		client.listRefs({ prefix: "refs/heads/", cursor: page1.cursor })
	).rejects.toThrow(GitInvalidInputError);
	await expect(client.listRefs({ prefix: "heads/" })).rejects.toThrow(
		GitInvalidInputError
	);
	await expect(client.listRefs({ prefix: "refs/../heads/" })).rejects.toThrow(
		GitInvalidInputError
	);

	// Detached HEAD (e.g. after a single-tag import) reports actual HEAD hash
	const tagImport = new GitClient(path.join(await useTmp(), "tag-import.git"));
	await tagImport.importFrom(repository, "v1.0.0-ann");
	const detachedRefs = await tagImport.listRefs();
	expect(detachedRefs.head).toEqual({ target: "HEAD", hash: commitHash });
});
