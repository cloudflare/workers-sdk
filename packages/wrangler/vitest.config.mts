import assert from "node:assert";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import ci from "ci-info";
import * as esbuild from "esbuild";
import { dedent } from "ts-dedent";
import { defaultExclude, defineConfig } from "vitest/config";
import { getVitestShard } from "../../tools/test/vitest-shard.cjs";
import type { Plugin } from "vitest/config";

const TEMPLATES_DIR = path.join(import.meta.dirname, "templates");

const OUTDIR = path.resolve(import.meta.dirname, "./.tmp/vitest-workers");
function embedWorkersPlugin() {
	return {
		name: "embed-workers",

		async resolveId(id) {
			if (id.startsWith("worker:")) {
				const name = id.substring("worker:".length);

				return `\0worker:${path.join(TEMPLATES_DIR, name)}.ts`;
			}
		},
		async load(id) {
			if (!id.startsWith(`\0worker:`)) {
				return null;
			}
			id = id.substring(`\0worker:`.length);
			const result = await esbuild.build({
				platform: "node", // Marks `node:*` imports as external
				format: "esm",
				target: "esnext",
				bundle: true,
				sourcemap: true,
				sourcesContent: false,
				metafile: true,
				entryPoints: [id],
				outdir: OUTDIR,
				external: ["cloudflare:email", "cloudflare:workers"],
			});
			const watchFiles = Object.keys(result?.metafile?.inputs ?? {});
			const scriptPath = Object.keys(result?.metafile?.outputs ?? {}).find(
				(filepath) => filepath.endsWith(".js")
			);
			assert(scriptPath);
			const absoluteScriptPath = JSON.stringify(
				path.resolve(import.meta.dirname, scriptPath)
			);

			for (const file of watchFiles) {
				this.addWatchFile(file);
			}

			return dedent /*javascript*/ `
				export default ${absoluteScriptPath};
			`;
		},
	} satisfies Plugin;
}

const TEST_FILES = ["**/__tests__/**/*.test.ts", "**/__tests__/**/*.test.tsx"];

/**
 * Calls that change Vitest's module registry. Test files in the "shared" project
 * reuse a worker and its module cache, where these would leak into later files.
 */
const MODULE_REGISTRY_CALL =
	/\b(?:vi|vitest)\.(?:mock|doMock|unmock|doUnmock|resetModules)\(/;

/**
 * Test files that touch process-wide state which `vitest.setup.ts` cannot reset
 * between files, so they must not share a worker with other files.
 */
const PROCESS_STATE_TEST_FILES = [
	// Its mocked API responses set a cookie in MSW's process-wide cookie store,
	// which MSW then sends with every later request.
	"src/__tests__/custom-api-headers.test.ts",
	// `r2 object get --pipe` ends the worker's real `process.stdout`.
	"src/__tests__/r2/pipe.test.ts",
	"src/__tests__/temporary-r2-containers.test.ts",
	// Asserts on a warning that `@cloudflare/workers-auth` emits once per process.
	"src/__tests__/whoami.test.ts",
];
for (const file of PROCESS_STATE_TEST_FILES) {
	assert(
		existsSync(path.join(import.meta.dirname, file)),
		`${file} does not exist; update PROCESS_STATE_TEST_FILES`
	);
}

/**
 * Test files that keep Vitest's default per-file isolation: files that mock
 * modules themselves, and `PROCESS_STATE_TEST_FILES`. All other files run in the
 * "shared" project, which skips re-spawning a worker and re-evaluating
 * Wrangler's module graph for each file. `src/__tests__/vitest.setup.ts` resets
 * process-wide state between those files.
 *
 * The list is built when Vitest loads this config, so restart watch mode after
 * adding the first `vi.mock()` (or similar) call to a test file.
 */
const ISOLATED_TEST_FILES = [
	...PROCESS_STATE_TEST_FILES,
	...globSync(TEST_FILES, {
		cwd: import.meta.dirname,
		exclude: (file) => file === "node_modules",
	})
		.filter((file) =>
			MODULE_REGISTRY_CALL.test(
				readFileSync(path.join(import.meta.dirname, file), "utf8")
			)
		)
		// Vitest matches `include` and `exclude` globs with forward slashes.
		.map((file) => file.split(path.sep).join("/")),
];

export default defineConfig({
	plugins: [embedWorkersPlugin()],
	test: {
		testTimeout: 50_000,
		pool: "forks",
		// Windows CI runs Miniflare alongside Wrangler. Leave capacity for its
		// workerd instances and native Git processes instead of saturating the runner.
		maxWorkers: ci.isCI && process.platform === "win32" ? 2 : undefined,
		// Vitest reads `shard` from inline test config but only types it as a CLI option.
		...{ shard: getVitestShard() },
		retry: 0,
		projects: [
			{
				extends: true,
				test: {
					include: ISOLATED_TEST_FILES,
					name: "isolated",
				},
			},
			{
				extends: true,
				test: {
					exclude: [...defaultExclude, ...ISOLATED_TEST_FILES],
					include: TEST_FILES,
					isolate: false,
					name: "shared",
					unstubGlobals: true,
				},
			},
		],
		// eslint-disable-next-line turbo/no-undeclared-env-vars -- TEST_REPORT_PATH is optionally set by CI
		outputFile: process.env.TEST_REPORT_PATH ?? ".e2e-test-report/index.html",
		setupFiles: path.resolve(
			import.meta.dirname,
			"src/__tests__/vitest.setup.ts"
		),
		globalSetup: path.resolve(
			import.meta.dirname,
			"src/__tests__/vitest.global.ts"
		),
		reporters: ["default", "html"],
		globals: true,
		unstubEnvs: true,
	},
});
