import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { clean } from "../../clean/clean";
import {
	parseFixtureSummary,
	parseVitestLog,
	refreshEstimates,
	selectRuns,
} from "../refresh-shard-estimates";
import type {
	FixtureEstimates,
	VitestEstimates,
} from "../refresh-shard-estimates";

// Shape of the runtime log CI uploads, with Turbo's prefixes and Vitest's colours.
function runtimeLog(wranglerSeconds: number) {
	return [
		"miniflare:test:ci: cache hit, replaying logs 1234",
		"miniflare:test:ci:  ✓ test/index.spec.ts (4 tests) 90000ms",
		"wrangler:test:ci: cache miss, executing 5678",
		`wrangler:test:ci:  \u001b[32m✓\u001b[39m src/__tests__/slow.test.ts (12 tests | 1 skipped) ${wranglerSeconds * 1000}ms`,
		"wrangler:test:ci:    ✓ suite (11)",
		"wrangler:test:ci:      ✓ a test 300ms",
		"wrangler:test:ci:  ✓ src/__tests__/fast.test.ts (2 tests) 1000ms",
		"wrangler:test:ci:  × src/__tests__/failing.test.ts (1 test | 1 failed) 50000ms",
		`wrangler:test:ci:    Duration  20.5s (tests 50%, import 30%, setup 20%)`,
	].join("\n");
}

function fixtureSummary(seconds: Record<string, number>) {
	return JSON.stringify({
		tasks: [
			...Object.entries(seconds).map(([name, duration]) => ({
				task: "test:ci",
				directory: `fixtures\\${name}`,
				cache: { status: "MISS" },
				execution: { startTime: 0, endTime: duration * 1000, exitCode: 0 },
			})),
			{
				task: "test:ci",
				directory: "fixtures/cached",
				cache: { status: "HIT" },
				execution: { startTime: 0, endTime: 99_000, exitCode: 0 },
			},
			{
				task: "test:ci",
				directory: "fixtures/vitest-plugin-examples/nested",
				cache: { status: "MISS" },
				execution: { startTime: 0, endTime: 99_000, exitCode: 0 },
			},
			{
				task: "build",
				directory: "fixtures/slow",
				cache: { status: "MISS" },
				execution: { startTime: 0, endTime: 99_000, exitCode: 0 },
			},
		],
	});
}

const current: { vitest: VitestEstimates; fixtures: FixtureEstimates } = {
	vitest: {
		miniflare: {
			macOS: { defaultTestSeconds: 1, fileOverheadSeconds: 1, testSeconds: {} },
			Windows: {
				defaultTestSeconds: 2,
				fileOverheadSeconds: 2,
				testSeconds: {},
			},
		},
		wrangler: {
			macOS: { defaultTestSeconds: 3, fileOverheadSeconds: 3, testSeconds: {} },
			Windows: {
				defaultTestSeconds: 4,
				fileOverheadSeconds: 4,
				testSeconds: {},
			},
		},
	},
	fixtures: { defaultSeconds: 10, seconds: { old: 50 } },
};

describe("parseVitestLog", () => {
	it("reads passed files and overhead, skipping replayed tasks", ({
		expect,
	}) => {
		const timings = parseVitestLog(runtimeLog(30));
		expect([...timings.keys()]).toEqual(["wrangler"]);
		expect(timings.get("wrangler")).toEqual({
			files: {
				"src/__tests__/slow.test.ts": 30,
				"src/__tests__/fast.test.ts": 1,
			},
			// 31s of tests at a 50% share leaves 31s for import and setup.
			overheadSeconds: 31,
		});
	});

	it("ignores a task that failed before running any test file", ({
		expect,
	}) => {
		const log = [
			"miniflare:test:ci: cache miss, executing 1234",
			"miniflare:test:ci: Error: Missing built entry point",
		].join("\n");
		expect(parseVitestLog(log).size).toBe(0);
	});
});

describe("selectRuns", () => {
	it("keeps the newest 40 runs from this repository", ({ expect }) => {
		const runs = [
			{ id: 1, head_repository: { full_name: "someone/workers-sdk" } },
			{ id: 2, head_repository: null },
			...Array.from({ length: 45 }, (_, index) => ({
				id: 100 + index,
				head_repository: { full_name: "cloudflare/workers-sdk" },
			})),
		];
		const selected = selectRuns(runs, "cloudflare/workers-sdk");
		expect(selected).toHaveLength(40);
		expect(selected[0]).toBe(100);
	});
});

describe("parseFixtureSummary", () => {
	it("reads executed, passing fixture tests by directory name", ({
		expect,
	}) => {
		expect(parseFixtureSummary(fixtureSummary({ slow: 40 }))).toEqual({
			slow: 40,
		});
	});
});

describe("refreshEstimates", () => {
	let root: string;
	let artifacts: string;

	beforeEach(() => {
		root = realpathSync(mkdtempSync(path.join(tmpdir(), "shard-estimates-")));
		artifacts = path.join(root, "artifacts");
		for (const file of [
			"packages/wrangler/src/__tests__/slow.test.ts",
			"packages/wrangler/src/__tests__/fast.test.ts",
			"fixtures/slow/package.json",
			"fixtures/quick/package.json",
			"fixtures/dev-registry/package.json",
		]) {
			mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			writeFileSync(path.join(root, file), "");
		}
	});
	afterEach(() => clean([root]));

	function addArtifact(
		run: string,
		name: string,
		file: string,
		contents: string
	) {
		const target = path.join(artifacts, run, name, file);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, contents);
	}

	it("uses medians across runs and keeps tables with too few runs", ({
		expect,
	}) => {
		for (const [run, seconds] of [
			["1", 20],
			["2", 30],
			["3", 100],
		] as const) {
			addArtifact(
				run,
				"turbo-runs-windows-latest-runtime-1",
				"ci-logs/runtime.log",
				runtimeLog(seconds)
			);
			addArtifact(
				run,
				"turbo-runs-windows-latest-fixtures-2",
				"runs/summary.json",
				fixtureSummary({ slow: seconds, quick: 2, removed: 90 })
			);
			// Linux timings are not used.
			addArtifact(
				run,
				"turbo-runs-ubuntu-latest-runtime-1",
				"ci-logs/runtime.log",
				runtimeLog(500)
			);
		}
		// Too few runs for macOS: the current table stays.
		addArtifact(
			"1",
			"turbo-runs-macos-latest-xlarge-runtime-1",
			"ci-logs/runtime.log",
			runtimeLog(500)
		);

		const result = refreshEstimates(root, artifacts, current);

		expect(result.vitest.wrangler.Windows).toEqual({
			defaultTestSeconds: 1,
			fileOverheadSeconds: 25.5,
			testSeconds: { "src/__tests__/slow.test.ts": 30 },
		});
		expect(result.vitest.wrangler.macOS).toEqual(current.vitest.wrangler.macOS);
		expect(result.vitest.miniflare).toEqual(current.vitest.miniflare);
		expect(result.fixtures).toEqual({
			defaultSeconds: 2,
			seconds: { slow: 30 },
		});
		expect(result.summary).toContain(
			"| wrangler (Windows) | 3 | 1 files (0 kept) |"
		);
		expect(result.summary).toContain("| wrangler (macOS) | 1 | kept |");
	});

	it("does not count runs whose task ran no test files", ({ expect }) => {
		for (const run of ["1", "2"]) {
			addArtifact(
				run,
				"turbo-runs-windows-latest-runtime-1",
				"ci-logs/runtime.log",
				runtimeLog(30)
			);
		}
		addArtifact(
			"3",
			"turbo-runs-windows-latest-runtime-1",
			"ci-logs/runtime.log",
			"wrangler:test:ci: cache miss, executing 1234\nwrangler:test:ci: Error"
		);

		const result = refreshEstimates(root, artifacts, current);

		expect(result.vitest.wrangler.Windows).toEqual(
			current.vitest.wrangler.Windows
		);
	});

	it("keeps listed fixtures that too few runs measured and a positive default", ({
		expect,
	}) => {
		// dev-registry ran in every run; Turbo replayed every other fixture.
		for (const run of ["1", "2", "3"]) {
			addArtifact(
				run,
				"turbo-runs-windows-latest-dev-registry-1",
				"runs/summary.json",
				fixtureSummary({ "dev-registry": 90 })
			);
		}
		const withSlow = {
			...current,
			fixtures: { defaultSeconds: 10, seconds: { slow: 50 } },
		};

		const result = refreshEstimates(root, artifacts, withSlow);

		expect(result.fixtures).toEqual({
			defaultSeconds: 10,
			seconds: { "dev-registry": 90, slow: 50 },
		});
		expect(result.summary).toContain(
			"| fixtures (Windows) | 3 | 2 fixtures (1 kept) | 10s |"
		);
	});

	it("does not list a fixture from fewer than three runs", ({ expect }) => {
		mkdirSync(path.join(root, "fixtures/sparse"));
		// `sparse` ran once: too few runs to list, but it still informs the default.
		addArtifact(
			"1",
			"turbo-runs-windows-latest-fixtures-1",
			"runs/summary.json",
			fixtureSummary({ slow: 60, quick: 4, sparse: 2 })
		);
		for (const run of ["2", "3"]) {
			addArtifact(
				run,
				"turbo-runs-windows-latest-fixtures-1",
				"runs/summary.json",
				fixtureSummary({ quick: 4 })
			);
		}

		const result = refreshEstimates(root, artifacts, current);

		expect(result.fixtures).toEqual({ defaultSeconds: 3, seconds: {} });
	});

	it("never rounds the fixture default to zero", ({ expect }) => {
		for (const run of ["1", "2", "3"]) {
			addArtifact(
				run,
				"turbo-runs-windows-latest-fixtures-1",
				"runs/summary.json",
				fixtureSummary({ quick: 0.2 })
			);
		}

		const result = refreshEstimates(root, artifacts, current);

		expect(result.fixtures.defaultSeconds).toBe(1);
	});
});
