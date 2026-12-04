import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { clean } from "../../clean/clean";
import {
	groupTestFiles,
	platformExclusion,
	readWorkspace,
	runsConcurrently,
	selectTestFiles,
} from "../repeat-changed-tests";
import type { WorkspacePackage } from "../repeat-changed-tests";

describe("selectTestFiles", () => {
	it("keeps Vitest test files in any extension Vitest runs", ({ expect }) => {
		expect(
			selectTestFiles([
				"packages/miniflare/test/plugins/artifacts/index.spec.ts",
				"packages/wrangler/src/__tests__/deploy.test.ts",
				"packages/vite-plugin-cloudflare/src/__tests__/a.spec.mts",
				"packages/wrangler/src/__tests__/b.test.tsx",
				"fixtures/c/tests/c.test.js",
				"packages/miniflare/src/index.ts",
				"packages/wrangler/src/__tests__/helpers/mock-console.ts",
				"README.md",
			])
		).toEqual([
			"fixtures/c/tests/c.test.js",
			"packages/miniflare/test/plugins/artifacts/index.spec.ts",
			"packages/vite-plugin-cloudflare/src/__tests__/a.spec.mts",
			"packages/wrangler/src/__tests__/b.test.tsx",
			"packages/wrangler/src/__tests__/deploy.test.ts",
		]);
	});
});

describe("platformExclusion", () => {
	it("follows the test partitions' platform exclusions", ({ expect }) => {
		expect(platformExclusion("fixtures/browser-run", "linux")).toBe(
			"CI does not run this fixture on linux"
		);
		expect(platformExclusion("fixtures/browser-run", "darwin")).toBeUndefined();
		expect(platformExclusion("packages/vitest-plugin", "win32")).toBe(
			"CI does not run this package on win32"
		);
		expect(
			platformExclusion("packages/vitest-plugin", "linux")
		).toBeUndefined();
		expect(platformExclusion("packages/miniflare", "win32")).toBeUndefined();
	});
});

describe("runsConcurrently", () => {
	it("runs fixtures one after another and packages at once", ({ expect }) => {
		expect(runsConcurrently("packages/miniflare")).toBe(true);
		expect(runsConcurrently("tools")).toBe(true);
		expect(runsConcurrently("fixtures/workers-with-assets-spa")).toBe(false);
	});
});

describe("readWorkspace", () => {
	let root: string;
	beforeEach(() => {
		root = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-tests-")));
	});
	afterEach(() => clean([root]));

	/** Write a workspace package with the given scripts and root files. */
	function writePackage(
		dir: string,
		scripts: Record<string, string>,
		files: string[] = []
	) {
		mkdirSync(path.join(root, dir), { recursive: true });
		writeFileSync(
			path.join(root, dir, "package.json"),
			JSON.stringify({ name: path.basename(dir), scripts })
		);
		for (const file of files) {
			writeFileSync(path.join(root, dir, file), "");
		}
	}

	it("reads how each package runs its tests", ({ expect }) => {
		writeFileSync(
			path.join(root, "pnpm-workspace.yaml"),
			[
				"packages:",
				'  - "packages/*"',
				'  - "packages/vite/playground/*"',
				'  - "packages/vite/playground"',
				'  - "fixtures/*"',
				'  - "tools"',
				"",
				"gitChecks: false",
				"",
			].join("\r\n")
		);
		writePackage("packages/runtime", { test: "vitest run" }, [
			"vitest.config.mts",
		]);
		writePackage(
			"packages/explorer",
			{ test: "vitest run", "test:e2e": "vitest run -c vitest.config.e2e.ts" },
			["vitest.config.mts", "vitest.config.e2e.ts"]
		);
		writePackage(
			"fixtures/browser",
			{ "pretest:ci": "playwright install chromium", "test:ci": "vitest run" },
			["vitest.config.mts"]
		);
		writePackage(
			"fixtures/remote",
			{
				"test:ci": "node run-tests.mjs",
				test: "vitest run --config vitest.workers.config.ts",
			},
			["vitest.workers.config.ts"]
		);
		writePackage("packages/lint", { test: "node rules/a.test.mjs" });
		writePackage("packages/vite", { test: "vitest run" }, ["vitest.config.ts"]);
		writePackage(
			"packages/vite/playground",
			{ test: "vitest run -c vitest.config.e2e.ts" },
			["vitest.config.e2e.ts"]
		);
		writePackage("packages/vite/playground/worker-♫", {});
		writePackage("tools", { "test:ci": "vitest run" }, ["vitest.config.mts"]);
		// Outside the workspace globs.
		writePackage("templates/hello-world", { test: "vitest run" });

		expect(Object.fromEntries(readWorkspace(root))).toEqual({
			"packages/runtime": {
				name: "runtime",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
			"packages/explorer": {
				name: "explorer",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: true,
			},
			"fixtures/browser": {
				name: "browser",
				usesVitest: true,
				hasPretestCi: true,
				hasCustomConfig: false,
			},
			"fixtures/remote": {
				name: "remote",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: true,
			},
			"packages/lint": {
				name: "lint",
				usesVitest: false,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
			"packages/vite": {
				name: "vite",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
			"packages/vite/playground": {
				name: "playground",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: true,
			},
			"packages/vite/playground/worker-♫": {
				name: "worker-♫",
				usesVitest: false,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
			tools: {
				name: "tools",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
		});
	});
});

describe("groupTestFiles", () => {
	const vitestPackage = (name: string): WorkspacePackage => ({
		name,
		usesVitest: true,
		hasPretestCi: false,
		hasCustomConfig: false,
	});
	const workspace = new Map<string, WorkspacePackage>([
		["packages/miniflare", vitestPackage("miniflare")],
		["packages/wrangler", vitestPackage("wrangler")],
		["packages/workers-shared", vitestPackage("@cloudflare/workers-shared")],
		["packages/create-cloudflare", vitestPackage("create-cloudflare")],
		[
			"fixtures/vitest-plugin-examples",
			vitestPackage("vitest-plugin-examples"),
		],
		["fixtures/browser-run", vitestPackage("browser-run")],
		[
			"packages/lint-config-shared",
			{
				name: "lint-config-shared",
				usesVitest: false,
				hasPretestCi: false,
				hasCustomConfig: false,
			},
		],
		[
			"fixtures/vitest-plugin-remote-bindings",
			{
				name: "vitest-plugin-remote-bindings",
				usesVitest: true,
				hasPretestCi: false,
				hasCustomConfig: true,
			},
		],
	]);
	const files = new Set([
		"packages/miniflare/package.json",
		"packages/miniflare/vitest.config.mts",
		"packages/wrangler/package.json",
		"packages/wrangler/vitest.config.mts",
		"packages/wrangler/e2e/vitest.config.mts",
		"packages/workers-shared/package.json",
		"packages/workers-shared/asset-worker/vitest.config.mts",
		"packages/workers-shared/router-worker/vitest.config.mts",
		"packages/create-cloudflare/package.json",
		"packages/create-cloudflare/vitest.config.mts",
		"packages/create-cloudflare/templates/hello-world/package.json",
		"packages/create-cloudflare/templates/hello-world/vitest.config.mts",
		"fixtures/vitest-plugin-examples/package.json",
		"fixtures/vitest-plugin-examples/vitest.config.ts",
		"fixtures/vitest-plugin-examples/durable-objects/vitest.config.ts",
		"fixtures/browser-run/package.json",
		"packages/lint-config-shared/package.json",
		"fixtures/vitest-plugin-remote-bindings/package.json",
	]);
	const exists = (file: string) => files.has(file);

	it("runs each package's files from its root with its own config", ({
		expect,
	}) => {
		const { groups, skipped } = groupTestFiles(
			[
				"packages/miniflare/test/a.spec.ts",
				"packages/miniflare/test/plugins/b.spec.ts",
				"packages/wrangler/src/__tests__/c.test.ts",
				// The root config's projects decide whether this runs on the platform.
				"fixtures/vitest-plugin-examples/durable-objects/test/d.test.ts",
			],
			workspace,
			exists,
			"linux"
		);
		expect(skipped).toEqual([]);
		expect(groups).toEqual([
			{
				packageDir: "packages/miniflare",
				packageName: "miniflare",
				config: undefined,
				files: [
					"packages/miniflare/test/a.spec.ts",
					"packages/miniflare/test/plugins/b.spec.ts",
				],
			},
			{
				packageDir: "packages/wrangler",
				packageName: "wrangler",
				config: undefined,
				files: ["packages/wrangler/src/__tests__/c.test.ts"],
			},
			{
				packageDir: "fixtures/vitest-plugin-examples",
				packageName: "vitest-plugin-examples",
				config: undefined,
				files: [
					"fixtures/vitest-plugin-examples/durable-objects/test/d.test.ts",
				],
			},
		]);
	});

	it("uses a subdirectory's config when the package root has none", ({
		expect,
	}) => {
		const { groups, skipped } = groupTestFiles(
			[
				"packages/workers-shared/asset-worker/tests/e.test.ts",
				"packages/workers-shared/router-worker/tests/f.test.ts",
				"packages/workers-shared/utils/tests/g.test.ts",
			],
			workspace,
			exists,
			"linux"
		);
		expect(skipped).toEqual([]);
		expect(groups).toEqual([
			{
				packageDir: "packages/workers-shared",
				packageName: "@cloudflare/workers-shared",
				config: "asset-worker/vitest.config.mts",
				files: ["packages/workers-shared/asset-worker/tests/e.test.ts"],
			},
			{
				packageDir: "packages/workers-shared",
				packageName: "@cloudflare/workers-shared",
				config: "router-worker/vitest.config.mts",
				files: ["packages/workers-shared/router-worker/tests/f.test.ts"],
			},
			{
				packageDir: "packages/workers-shared",
				packageName: "@cloudflare/workers-shared",
				config: undefined,
				files: ["packages/workers-shared/utils/tests/g.test.ts"],
			},
		]);
	});

	it("skips files the test partitions don't run", ({ expect }) => {
		const { groups, skipped } = groupTestFiles(
			[
				"packages/wrangler/e2e/deploy.test.ts",
				"packages/create-cloudflare/templates/hello-world/test/index.spec.ts",
				"packages/lint-config-shared/rules/__tests__/h.test.mjs",
				"fixtures/browser-run/test/i.test.ts",
				"fixtures/vitest-plugin-remote-bindings/test/k.spec.ts",
				"scripts/j.test.ts",
			],
			workspace,
			exists,
			"linux"
		);
		expect(groups).toEqual([]);
		expect(skipped).toEqual([
			{
				file: "packages/wrangler/e2e/deploy.test.ts",
				reason: "end-to-end tests run in their own workflows",
			},
			{
				file: "packages/create-cloudflare/templates/hello-world/test/index.spec.ts",
				reason: "not in a workspace package",
			},
			{
				file: "packages/lint-config-shared/rules/__tests__/h.test.mjs",
				reason: "packages/lint-config-shared does not use Vitest",
			},
			{
				file: "fixtures/browser-run/test/i.test.ts",
				reason: "CI does not run this fixture on linux",
			},
			{
				file: "fixtures/vitest-plugin-remote-bindings/test/k.spec.ts",
				reason:
					"fixtures/vitest-plugin-remote-bindings runs Vitest with a custom config through its own scripts",
			},
			{ file: "scripts/j.test.ts", reason: "not in a workspace package" },
		]);
	});
});
