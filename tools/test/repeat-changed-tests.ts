import assert from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import { globSync } from "tinyglobby";
import { isFixtureSkippedOn } from "./fixture-shard.mts";

/**
 * Runs every Vitest test file a change adds or edits several times at once,
 * with retries disabled, and fails if any run fails.
 *
 * The runs are separate Vitest processes started together, so the files also
 * run under CPU and port contention. A test that fails only a few percent of
 * the time usually passes a single CI run; this catches it before it lands.
 */

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CUSTOM_CONFIG = /^vitest\..*config.*\.[cm]?[jt]s$/;
const VITEST_CONFIG_NAMES = [
	"vitest.config.ts",
	"vitest.config.mts",
	"vitest.config.cts",
	"vitest.config.js",
	"vitest.config.mjs",
	"vitest.config.cjs",
];

/** A workspace package, as far as running its Vitest tests is concerned. */
export interface WorkspacePackage {
	name: string;
	/** Whether any of its scripts runs Vitest. */
	usesVitest: boolean;
	/** Whether it prepares its tests in a `pretest:ci` script, e.g. by installing a browser. */
	hasPretestCi: boolean;
	/** Whether its root holds a Vitest config with a custom name, which only its own scripts select. */
	hasCustomConfig: boolean;
}

/** Test files that one Vitest invocation runs, in one workspace package. */
export interface TestGroup {
	/** Repository-relative directory of the package that owns the files. */
	packageDir: string;
	/** Package name, used to build and prepare the package. */
	packageName: string;
	/**
	 * Package-relative config of the subdirectory that holds the files, run as
	 * `--config <config> --dir <its directory>` from the package root like
	 * `workers-shared` does. Undefined to use the package's own config, or
	 * Vitest's defaults if it has none.
	 */
	config?: string;
	/** Repository-relative test file paths. */
	files: string[];
}

export interface Skipped {
	file: string;
	reason: string;
}

/** Pick the test files from the paths a change adds or edits. */
export function selectTestFiles(changed: string[]): string[] {
	return changed
		.map((file) => file.replaceAll("\\", "/"))
		.filter((file) => TEST_FILE.test(file))
		.sort();
}

/**
 * Why the test partitions never run a package's tests on `platform`, if they
 * don't. The repeated runs follow the same exclusions.
 */
export function platformExclusion(
	packageDir: string,
	platform: NodeJS.Platform
): string | undefined {
	const [parent, name] = packageDir.split("/");
	if (parent === "fixtures" && isFixtureSkippedOn(name, platform)) {
		return `CI does not run this fixture on ${platform}`;
	}
	// The integrations partition leaves this package out on Windows.
	if (packageDir === "packages/vitest-plugin" && platform === "win32") {
		return "CI does not run this package on win32";
	}
	return undefined;
}

/**
 * Group test files by the workspace package and Vitest invocation that run
 * them.
 *
 * Each file runs from its package root, as `test:ci` does. A package's own
 * `vitest.config.*` applies when it has one, with any projects and platform
 * exclusions it defines. Otherwise the closest config between the file and
 * the package root applies, if any. Skipped are end-to-end tests, which run
 * in their own workflows and need credentials, files outside workspace
 * packages (such as project templates), packages that don't use Vitest, and
 * packages CI never tests on `platform`.
 */
export function groupTestFiles(
	files: string[],
	workspace: Map<string, WorkspacePackage>,
	exists: (file: string) => boolean,
	platform: NodeJS.Platform
): { groups: TestGroup[]; skipped: Skipped[] } {
	const groups = new Map<string, TestGroup>();
	const skipped: Skipped[] = [];
	const findConfig = (dir: string) =>
		VITEST_CONFIG_NAMES.map((name) => path.posix.join(dir, name)).find(exists);
	for (const file of files) {
		if (file.split("/").includes("e2e")) {
			skipped.push({
				file,
				reason: "end-to-end tests run in their own workflows",
			});
			continue;
		}
		const packageDir = closestAncestor(file, (dir) =>
			exists(path.posix.join(dir, "package.json"))
		);
		const workspacePackage =
			packageDir === undefined ? undefined : workspace.get(packageDir);
		if (packageDir === undefined || workspacePackage === undefined) {
			skipped.push({ file, reason: "not in a workspace package" });
			continue;
		}
		if (!workspacePackage.usesVitest) {
			skipped.push({ file, reason: `${packageDir} does not use Vitest` });
			continue;
		}
		const exclusion = platformExclusion(packageDir, platform);
		if (exclusion !== undefined) {
			skipped.push({ file, reason: exclusion });
			continue;
		}
		let config: string | undefined;
		if (findConfig(packageDir) === undefined) {
			closestAncestor(file, (dir) => {
				config = findConfig(dir);
				return config !== undefined || dir === packageDir;
			});
			if (config === undefined && workspacePackage.hasCustomConfig) {
				skipped.push({
					file,
					reason: `${packageDir} runs Vitest with a custom config through its own scripts`,
				});
				continue;
			}
		}
		config &&= path.posix.relative(packageDir, config);
		const key = `${packageDir}\0${config ?? ""}`;
		let group = groups.get(key);
		if (group === undefined) {
			group = {
				packageDir,
				packageName: workspacePackage.name,
				config,
				files: [],
			};
			groups.set(key, group);
		}
		group.files.push(file);
	}
	return { groups: [...groups.values()], skipped };
}

/**
 * Whether a package's runs can start together. Fixtures run `wrangler dev`
 * against their own directory, so concurrent copies would share its
 * `.wrangler/state` and register the same Workers in the dev registry, and
 * fail where a single run doesn't. Their runs go one after another.
 */
export function runsConcurrently(packageDir: string): boolean {
	return !packageDir.startsWith("fixtures/");
}

/** Describe a group's Vitest invocation in logs. */
function describeGroup({ packageDir, config }: TestGroup): string {
	return config === undefined ? packageDir : `${packageDir} (${config})`;
}

/** Vitest arguments that select a group's config, relative to its package root. */
function configArgs({ config }: TestGroup): string[] {
	return config === undefined
		? []
		: [`--config=${config}`, `--dir=${path.posix.dirname(config)}`];
}

/** Return the closest directory above `file` that matches, stopping at the root. */
function closestAncestor(
	file: string,
	matches: (dir: string) => boolean
): string | undefined {
	let dir = path.posix.dirname(file);
	while (true) {
		if (matches(dir)) {
			return dir;
		}
		if (dir === ".") {
			return undefined;
		}
		dir = path.posix.dirname(dir);
	}
}

/** Map each workspace package directory to the package. */
export function readWorkspace(root: string): Map<string, WorkspacePackage> {
	const manifest = readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
	// `[^\n]` rather than `.`, which stops at the `\r` of a CRLF checkout.
	const section = /^packages:\r?\n((?:[ \t]+-[^\n]*\n)+)/m.exec(manifest);
	assert(section, "Expected a packages list in pnpm-workspace.yaml");
	const patterns = Array.from(
		section[1].matchAll(/-\s*["']?([^"'\n]+)["']?/g),
		(match) => `${match[1].trim()}/package.json`
	);
	const workspace = new Map<string, WorkspacePackage>();
	for (const manifestPath of globSync(patterns, {
		cwd: root,
		ignore: ["**/node_modules/**"],
	})) {
		const { name, scripts = {} } = JSON.parse(
			readFileSync(path.join(root, manifestPath), "utf8")
		) as { name?: string; scripts?: Record<string, string> };
		if (name !== undefined) {
			workspace.set(path.posix.dirname(manifestPath), {
				name,
				usesVitest: Object.values(scripts).some((script) =>
					/\bvitest\b/.test(script)
				),
				hasPretestCi: scripts["pretest:ci"] !== undefined,
				hasCustomConfig: readdirSync(
					path.join(root, path.dirname(manifestPath))
				).some(
					(entry) =>
						CUSTOM_CONFIG.test(entry) && !VITEST_CONFIG_NAMES.includes(entry)
				),
			});
		}
	}
	return workspace;
}

/** List the files that differ between `base` and `HEAD`, excluding deletions. */
function changedFiles(root: string, base: string): string[] {
	// NUL-separated output leaves paths with non-ASCII characters unquoted.
	const result = spawnSync(
		"git",
		["diff", "-z", "--name-only", "--diff-filter=AMR", base, "HEAD"],
		{ cwd: root, encoding: "utf8" }
	);
	if (result.status !== 0) {
		throw new Error(`git diff against ${base} failed: ${result.stderr}`);
	}
	return result.stdout.split("\0").filter(Boolean);
}

/** Express a repository-relative file as a Vitest filter for `cwd`. */
function relativeFilter(root: string, cwd: string, file: string): string {
	return path.relative(cwd, path.join(root, file)).replaceAll("\\", "/");
}

/** Run a Node.js entry point and fail if it does. */
function runNode(args: string[], cwd: string) {
	const result = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(`${args.join(" ")} exited with ${result.status}`);
	}
}

interface RunResult {
	run: number;
	exitCode: number;
	log: string;
	/** Test file (repository-relative) to its failed test names; empty if it passed. */
	files: Map<string, string[]>;
}

interface VitestJsonReport {
	testResults: {
		name: string;
		status: string;
		assertionResults: { fullName: string; status: string }[];
	}[];
}

/** Start one Vitest run of `files` and collect its per-file results. */
function runVitest(
	root: string,
	vitest: string,
	group: TestGroup,
	run: number,
	outDir: string
): Promise<RunResult> {
	const cwd = path.join(root, group.packageDir);
	const report = path.join(outDir, `run-${run}.json`);
	const logPath = path.join(outDir, `run-${run}.log`);
	// Keep the saved logs plain text. Vitest colours output whenever FORCE_COLOR is set.
	const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
	delete env.FORCE_COLOR;
	// Run complete files on every attempt instead of the CI partition's shard.
	delete env.CI_TEST_SHARD;
	const child = spawn(
		process.execPath,
		[
			vitest,
			"run",
			...configArgs(group),
			"--retry=0",
			// The config may not run every file on this platform.
			"--passWithNoTests",
			"--reporter=default",
			"--reporter=json",
			`--outputFile=${report}`,
			...group.files.map((file) => relativeFilter(root, cwd, file)),
		],
		{ cwd, env, stdio: ["ignore", "pipe", "pipe"] }
	);
	const chunks: Buffer[] = [];
	child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
	child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code, signal) => {
			const log = Buffer.concat(chunks).toString("utf8");
			writeFileSync(logPath, log);
			const results = new Map<string, string[]>();
			if (existsSync(report)) {
				const json = JSON.parse(
					readFileSync(report, "utf8")
				) as VitestJsonReport;
				for (const result of json.testResults) {
					const file = path.relative(root, result.name).replaceAll("\\", "/");
					const failed = result.assertionResults
						.filter(({ status }) => status === "failed")
						.map(({ fullName }) => fullName);
					if (result.status !== "passed" && failed.length === 0) {
						failed.push(`(file ${result.status})`);
					}
					// A file in several projects is reported once per project; it
					// passes only if every project passes.
					results.set(file, [...(results.get(file) ?? []), ...failed]);
				}
			}
			resolve({
				run,
				exitCode: code ?? (signal ? 1 : 0),
				log,
				files: results,
			});
		});
	});
}

/** Print each run's output, keeping passing runs collapsed in GitHub's log. */
function printRuns(group: TestGroup, runs: RunResult[]) {
	// eslint-disable-next-line turbo/no-undeclared-env-vars -- GitHub Actions sets this; it only changes how logs are grouped
	const github = process.env.GITHUB_ACTIONS === "true";
	for (const run of runs) {
		const outcome = run.exitCode === 0 ? "passed" : "failed";
		const title = `${describeGroup(group)}: run ${run.run}/${runs.length} ${outcome}`;
		if (github && run.exitCode === 0) {
			console.log(`::group::${title}\n${run.log}\n::endgroup::`);
		} else {
			console.log(`\n===== ${title} =====\n${run.log}`);
		}
	}
}

/** Summarise each file's outcome across runs, and report failures. */
function summarise(group: TestGroup, files: string[], runs: RunResult[]) {
	let failed = false;
	const rows: string[] = [];
	for (const file of files) {
		const failures = new Set<string>();
		let passes = 0;
		for (const run of runs) {
			const result = run.files.get(file);
			if (result === undefined) {
				failures.add(`(no result in run ${run.run})`);
			} else if (result.length === 0) {
				passes++;
			} else {
				result.forEach((test) => failures.add(test));
			}
		}
		if (passes < runs.length) {
			failed = true;
			console.log(
				`::error file=${file}::Passed ${passes} of ${runs.length} runs. Failed: ${[...failures].join("; ")}`
			);
		}
		const failedTests = [...failures].map((test) => `\`${test}\``).join(", ");
		rows.push(
			`| \`${file}\` | ${passes}/${runs.length} | ${failedTests || "-"} |`
		);
	}
	// A run can also fail outside any test file, for example on an unhandled
	// error or a config that fails to load.
	for (const { run, exitCode, files: results } of runs) {
		const testsPassed = files.every((file) => results.get(file)?.length === 0);
		if (exitCode !== 0 && testsPassed) {
			failed = true;
			console.log(
				`::error::${describeGroup(group)}: run ${run}/${runs.length} exited with code ${exitCode} outside any failed test`
			);
		}
	}
	return { failed, rows };
}

function writeSummary(markdown: string) {
	console.log(markdown);
	// eslint-disable-next-line turbo/no-undeclared-env-vars -- GitHub Actions provides the job summary path
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) {
		appendFileSync(summary, `${markdown}\n`);
	}
}

async function main() {
	const { values } = parseArgs({
		options: {
			// `~` rather than `^`, which cmd.exe treats as an escape character.
			base: { type: "string", default: "HEAD~1" },
			runs: { type: "string", default: "5" },
		},
	});
	const runCount = Number(values.runs);
	assert(Number.isSafeInteger(runCount) && runCount > 0, "Invalid --runs");
	const root = path.resolve(import.meta.dirname, "../..");
	// The runner owns this directory, so clearing an earlier run's logs is safe.
	const outRoot = path.join(root, ".turbo/repeat-tests");
	// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- clear an earlier local run's logs without depending on a workspace build
	rmSync(outRoot, { recursive: true, force: true, maxRetries: 3 });

	const workspace = readWorkspace(root);
	const files = selectTestFiles(changedFiles(root, values.base));
	const { groups, skipped } = groupTestFiles(
		files,
		workspace,
		(file) => existsSync(path.join(root, file)),
		process.platform
	);
	const lines = [`## Changed test files, ${runCount} runs each`];
	for (const { file, reason } of skipped) {
		lines.push(`- Skipped \`${file}\`: ${reason}.`);
	}
	if (groups.length === 0) {
		writeSummary([...lines, "", "No Vitest test files changed."].join("\n"));
		return;
	}

	// Use pnpm's Node entry point rather than a shell or Windows .cmd shim.
	// eslint-disable-next-line turbo/no-undeclared-env-vars -- pnpm provides this entry point to the root script, which runs outside Turbo
	const pnpm = process.env.npm_execpath;
	assert(pnpm, "Run this script with pnpm run test:ci:repeat-changed");

	// Build the packages under test, and their dependencies, as `test:ci` does.
	runNode(
		[
			createRequire(import.meta.url).resolve("turbo/bin/turbo"),
			"run",
			"build",
			...groups.map(({ packageName }) => `--filter=${packageName}`),
		],
		root
	);
	// Run the hooks that prepare a package's tests, as `pnpm run test:ci` does.
	const packages = new Map(groups.map((group) => [group.packageDir, group]));
	for (const { packageDir, packageName } of packages.values()) {
		if (workspace.get(packageDir)?.hasPretestCi) {
			runNode([pnpm, `--filter=${packageName}`, "run", "pretest:ci"], root);
		}
	}

	let failed = false;
	const rows = [
		"| File | Passing runs | Failed tests |",
		"| ---- | ------------ | ------------ |",
	];
	for (const [index, group] of groups.entries()) {
		const cwd = path.join(root, group.packageDir);
		const vitest = path.join(
			path.dirname(
				createRequire(path.join(cwd, "package.json")).resolve(
					"vitest/package.json"
				)
			),
			"vitest.mjs"
		);
		const outDir = path.join(outRoot, String(index));
		mkdirSync(outDir, { recursive: true });

		const concurrent = runsConcurrently(group.packageDir);
		console.log(
			`Running ${group.files.length} file(s) in ${describeGroup(group)}, ${runCount} runs ${concurrent ? "at once" : "one after another"}:\n${group.files.join("\n")}`
		);
		const start = (run: number) => runVitest(root, vitest, group, run, outDir);
		const runs: RunResult[] = [];
		if (concurrent) {
			runs.push(
				...(await Promise.all(
					Array.from({ length: runCount }, (_, run) => start(run + 1))
				))
			);
		} else {
			for (let run = 1; run <= runCount; run++) {
				runs.push(await start(run));
			}
		}
		printRuns(group, runs);
		// A file no run reported is one the config doesn't run on this platform.
		const included = group.files.filter((file) =>
			runs.some((run) => run.files.has(file))
		);
		for (const unlisted of group.files.filter(
			(file) => !included.includes(file)
		)) {
			lines.push(
				`- Skipped \`${unlisted}\`: not run by ${describeGroup(group)}'s Vitest config on ${process.platform}.`
			);
		}
		const result = summarise(group, included, runs);
		failed ||= result.failed;
		rows.push(...result.rows);
	}

	if (rows.length === 2) {
		rows.push("| No changed test file runs on this platform. | | |");
	}
	writeSummary([...lines, "", ...rows].join("\n"));
	if (failed) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error);
		process.exit(1);
	});
}
