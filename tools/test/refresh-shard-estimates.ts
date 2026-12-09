import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import type { ShardEstimates } from "./vitest-duration-sequencer.ts";

type OS = "macOS" | "Windows";
type RuntimePackage = "miniflare" | "wrangler";

/** Shape of `vitest-shard-estimates.json`. */
export type VitestEstimates = Record<
	RuntimePackage,
	Record<OS, ShardEstimates>
>;

/** Shape of `fixture-shard-estimates.json`. */
export interface FixtureEstimates {
	/** Test time for fixtures not listed in `seconds`. */
	defaultSeconds: number;
	/** Test time of the slowest fixtures, keyed by directory name. */
	seconds: Record<string, number>;
}

/** One package's Vitest run in one CI shard. */
export interface VitestShardTiming {
	/** Passed test files and their test time in seconds. */
	files: Record<string, number>;
	/** Import, setup, and transform time summed over the shard's files. */
	overheadSeconds?: number;
}

/** Durations observed for one package on one OS across CI runs. */
interface VitestSamples {
	runs: Set<string>;
	files: Map<string, number[]>;
	overheadSeconds: number;
	overheadFiles: number;
}

// A table is only replaced when enough runs executed its tests: a single run
// can be skewed by a slow runner or by the PR that triggered it.
const MIN_RUNS = 3;
// Files and fixtures below these durations share one default estimate.
const MIN_LISTED_TEST_SECONDS = 5;
const MIN_LISTED_FIXTURE_SECONDS = 20;
const RUNTIME_PACKAGES: RuntimePackage[] = ["miniflare", "wrangler"];
const PACKAGE_ROOTS: Record<RuntimePackage, string> = {
	miniflare: "packages/miniflare",
	wrangler: "packages/wrangler",
};

/**
 * Read each package's per-file test durations from a runtime shard's Turbo log.
 * Tasks replayed from Turbo's cache are skipped, since their durations come
 * from an earlier run that may already have been counted. So are tasks that
 * ran no test files.
 *
 * @param log Output of `turbo run test:ci --log-order=stream`.
 * @returns Timings for each package that ran its tests.
 */
export function parseVitestLog(
	log: string
): Map<RuntimePackage, VitestShardTiming> {
	const timings = new Map<RuntimePackage, VitestShardTiming>();
	const replayed = new Set<string>();
	for (const line of stripVTControlCharacters(log).split(/\r?\n/)) {
		const prefixed = /^([\w@/.-]+):test:ci: (.*)$/.exec(line);
		if (!prefixed) {
			continue;
		}
		const [, pkg, output] = prefixed;
		if (!isRuntimePackage(pkg)) {
			continue;
		}
		if (output.startsWith("cache hit")) {
			replayed.add(pkg);
			continue;
		}
		const timing = timings.get(pkg) ?? { files: {} };
		timings.set(pkg, timing);
		// File lines are the only ones with a test count: `✓ path (3 tests) 120ms`.
		const file =
			/^ ✓ (\S+\.(?:test|spec)\.[cm]?[jt]sx?) \(\d+ tests?[^)]*\) (\d+)ms\s*$/.exec(
				output
			);
		if (file) {
			timing.files[file[1]] = Number(file[2]) / 1000;
			continue;
		}
		// Phase shares are summed over files, so the non-test share relative to
		// the test share scales the summed test time into summed overhead.
		const testsShare = /^\s*Duration\s.*\(.*\btests (\d+)%/.exec(output);
		if (testsShare && Number(testsShare[1]) > 0) {
			const share = Number(testsShare[1]);
			const testSeconds = Object.values(timing.files).reduce(
				(sum, seconds) => sum + seconds,
				0
			);
			timing.overheadSeconds = (testSeconds * (100 - share)) / share;
		}
	}
	for (const [pkg, timing] of timings) {
		// A task can fail before Vitest runs any file, e.g. in a pre-test check.
		if (replayed.has(pkg) || Object.keys(timing.files).length === 0) {
			timings.delete(pkg);
		}
	}
	return timings;
}

/**
 * Read fixture test durations from a fixture shard's Turbo run summary.
 * Only tasks that ran and passed are included.
 *
 * @param summary Contents of `.turbo/runs/<id>.json` from `turbo run --summarize`.
 * @returns Seconds per fixture directory name.
 */
export function parseFixtureSummary(summary: string): Record<string, number> {
	const { tasks } = JSON.parse(summary) as {
		tasks: {
			task: string;
			directory: string;
			cache: { status: string };
			execution?: { startTime: number; endTime: number; exitCode: number };
		}[];
	};
	const durations: Record<string, number> = {};
	for (const { task, directory, cache, execution } of tasks) {
		// Nested workspace projects inside a fixture are not separate shards.
		const [parent, name, ...nested] = directory.split(/[\\/]/);
		if (
			task !== "test:ci" ||
			parent !== "fixtures" ||
			nested.length > 0 ||
			cache.status !== "MISS" ||
			execution?.exitCode !== 0
		) {
			continue;
		}
		durations[name] = (execution.endTime - execution.startTime) / 1000;
	}
	return durations;
}

/**
 * Build estimates from the `turbo-runs-*` artifacts of recent CI runs.
 * Tables without enough runs keep their current values, as do listed items
 * that too few runs measured.
 *
 * @param root Workspace root, used to drop files and fixtures that no longer exist.
 * @param artifactsDir Directory holding `<run id>/<artifact name>/` folders.
 * @param current Estimates to keep where there is too little data.
 * @returns New estimates and a Markdown summary of what changed.
 */
export function refreshEstimates(
	root: string,
	artifactsDir: string,
	current: { vitest: VitestEstimates; fixtures: FixtureEstimates }
): { vitest: VitestEstimates; fixtures: FixtureEstimates; summary: string } {
	const runtime = new Map<string, VitestSamples>();
	const fixtureRuns = new Set<string>();
	const fixtureSamples = new Map<string, number[]>();

	for (const run of listDirectories(artifactsDir)) {
		for (const artifact of listDirectories(path.join(artifactsDir, run))) {
			const match =
				/^turbo-runs-(\w+)-.*?-(runtime|fixtures|dev-registry)-\d+$/.exec(
					artifact
				);
			const os = match && osFromRunner(match[1]);
			if (!match || !os) {
				continue;
			}
			const dir = path.join(artifactsDir, run, artifact);
			if (match[2] === "runtime") {
				const log = path.join(dir, "ci-logs", "runtime.log");
				if (!existsSync(log)) {
					continue;
				}
				for (const [pkg, timing] of parseVitestLog(readFileSync(log, "utf8"))) {
					addVitestSamples(runtime, `${pkg}/${os}`, run, timing);
				}
			} else if (os === "Windows") {
				// Windows is the slowest fixture runner, so every OS uses its timings.
				for (const summary of listFiles(path.join(dir, "runs"))) {
					const durations = parseFixtureSummary(
						readFileSync(path.join(dir, "runs", summary), "utf8")
					);
					for (const [fixture, seconds] of Object.entries(durations)) {
						fixtureRuns.add(run);
						pushSample(fixtureSamples, fixture, seconds);
					}
				}
			}
		}
	}

	const summary = [
		"| Estimates | Runs | Listed | Default | Overhead |",
		"| --- | --- | --- | --- | --- |",
	];
	const vitest = structuredClone(current.vitest);
	for (const pkg of RUNTIME_PACKAGES) {
		for (const os of ["macOS", "Windows"] as const) {
			const samples = runtime.get(`${pkg}/${os}`);
			const runs = samples?.runs.size ?? 0;
			if (!samples || runs < MIN_RUNS) {
				summary.push(`| ${pkg} (${os}) | ${runs} | kept | | |`);
				continue;
			}
			const table = vitest[pkg][os];
			const { listed, kept, defaultSeconds } = splitEstimates(
				samples.files,
				{ listed: table.testSeconds, defaultSeconds: table.defaultTestSeconds },
				{
					digits: 1,
					exists: (file) =>
						existsSync(path.join(root, PACKAGE_ROOTS[pkg], file)),
					threshold: MIN_LISTED_TEST_SECONDS,
				}
			);
			const overhead = samples.overheadFiles
				? round(samples.overheadSeconds / samples.overheadFiles, 1)
				: table.fileOverheadSeconds;
			vitest[pkg][os] = {
				defaultTestSeconds: defaultSeconds,
				fileOverheadSeconds: overhead,
				testSeconds: listed,
			};
			summary.push(
				`| ${pkg} (${os}) | ${runs} | ${Object.keys(listed).length} files (${kept} kept) | ${defaultSeconds}s | ${overhead}s |`
			);
		}
	}

	let fixtures = current.fixtures;
	if (fixtureRuns.size < MIN_RUNS) {
		summary.push(`| fixtures (Windows) | ${fixtureRuns.size} | kept | | |`);
	} else {
		const { listed, kept, defaultSeconds } = splitEstimates(
			fixtureSamples,
			{
				listed: current.fixtures.seconds,
				defaultSeconds: current.fixtures.defaultSeconds,
			},
			{
				digits: 0,
				exists: (fixture) => existsSync(path.join(root, "fixtures", fixture)),
				threshold: MIN_LISTED_FIXTURE_SECONDS,
			}
		);
		fixtures = { defaultSeconds, seconds: listed };
		summary.push(
			`| fixtures (Windows) | ${fixtureRuns.size} | ${Object.keys(listed).length} fixtures (${kept} kept) | ${defaultSeconds}s | |`
		);
	}

	return { vitest, fixtures, summary: summary.join("\n") };
}

function addVitestSamples(
	samples: Map<string, VitestSamples>,
	key: string,
	run: string,
	timing: VitestShardTiming
) {
	const entry = samples.get(key) ?? {
		runs: new Set(),
		files: new Map(),
		overheadSeconds: 0,
		overheadFiles: 0,
	};
	samples.set(key, entry);
	entry.runs.add(run);
	for (const [file, seconds] of Object.entries(timing.files)) {
		pushSample(entry.files, file, seconds);
	}
	if (timing.overheadSeconds !== undefined) {
		entry.overheadSeconds += timing.overheadSeconds;
		entry.overheadFiles += Object.keys(timing.files).length;
	}
}

/**
 * List items at or above a threshold by their median duration, slowest first,
 * and average the rest into one default.
 *
 * Turbo caches fixtures independently, and a cancelled shard leaves files
 * unsampled, so recent runs need not have measured every slow item. An item is
 * only listed, or its estimate changed, once at least `MIN_RUNS` runs measured
 * it, so one slow run cannot leave a sticky estimate. The default stays as it
 * is when no faster item was measured. The default
 * is never zero: equal zero costs would put every unlisted item in one shard.
 *
 * @param samples Measured durations per item.
 * @param current The table being replaced.
 * @param options Rounding for the default, an existence check that drops
 * deleted items, and the minimum duration to list an item.
 * @returns Listed items, how many kept their current estimate, and the default.
 */
function splitEstimates(
	samples: Map<string, number[]>,
	current: { listed: Record<string, number>; defaultSeconds: number },
	options: {
		digits: number;
		exists: (name: string) => boolean;
		threshold: number;
	}
) {
	const estimates: [name: string, seconds: number, measured: boolean][] = [];
	let kept = 0;
	for (const name of new Set([
		...Object.keys(current.listed),
		...samples.keys(),
	])) {
		if (!options.exists(name)) {
			continue;
		}
		const durations = samples.get(name) ?? [];
		const listedSeconds = current.listed[name];
		if (durations.length >= MIN_RUNS) {
			estimates.push([name, median(durations), true]);
		} else if (listedSeconds !== undefined) {
			estimates.push([name, listedSeconds, false]);
			kept++;
		} else if (median(durations) < options.threshold) {
			// Too few runs to list a new item, but enough to inform the default.
			estimates.push([name, median(durations), true]);
		}
	}
	estimates.sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
	const listed: Record<string, number> = {};
	const rest: number[] = [];
	for (const [name, seconds, measured] of estimates) {
		if (seconds >= options.threshold) {
			listed[name] = Math.round(seconds);
		} else if (measured) {
			rest.push(seconds);
		}
	}
	const smallest = 10 ** -options.digits;
	const defaultSeconds = rest.length
		? Math.max(
				round(
					rest.reduce((sum, seconds) => sum + seconds, 0) / rest.length,
					options.digits
				),
				smallest
			)
		: current.defaultSeconds;
	return { listed, kept, defaultSeconds };
}

function pushSample(
	samples: Map<string, number[]>,
	key: string,
	value: number
) {
	const values = samples.get(key) ?? [];
	values.push(value);
	samples.set(key, values);
}

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
}

function round(value: number, digits: number) {
	return Number(value.toFixed(digits));
}

function osFromRunner(runner: string): OS | undefined {
	return runner === "macos"
		? "macOS"
		: runner === "windows"
			? "Windows"
			: undefined;
}

function isRuntimePackage(name: string): name is RuntimePackage {
	return (RUNTIME_PACKAGES as string[]).includes(name);
}

function listDirectories(dir: string) {
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name);
}

function listFiles(dir: string) {
	return existsSync(dir)
		? readdirSync(dir).filter((name) => name.endsWith(".json"))
		: [];
}

function writeJson(file: string, value: unknown) {
	writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`);
}

// Rewrites the estimate files in place and writes a Markdown summary for the
// pull request that `.github/workflows/refresh-shard-estimates.yml` opens.
if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			artifacts: { type: "string" },
			summary: { type: "string" },
		},
	});
	if (!values.artifacts || !values.summary) {
		throw new Error("Expected --artifacts=<dir> --summary=<file>");
	}
	const root = path.resolve(import.meta.dirname, "../..");
	const vitestFile = path.join(
		import.meta.dirname,
		"vitest-shard-estimates.json"
	);
	const fixturesFile = path.join(
		import.meta.dirname,
		"fixture-shard-estimates.json"
	);
	const result = refreshEstimates(root, values.artifacts, {
		vitest: JSON.parse(readFileSync(vitestFile, "utf8")),
		fixtures: JSON.parse(readFileSync(fixturesFile, "utf8")),
	});
	writeJson(vitestFile, result.vitest);
	writeJson(fixturesFile, result.fixtures);
	writeFileSync(values.summary, `${result.summary}\n`);
}
