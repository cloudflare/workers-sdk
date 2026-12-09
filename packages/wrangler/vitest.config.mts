import assert from "node:assert";
import path from "node:path";
import ci from "ci-info";
import * as esbuild from "esbuild";
import { dedent } from "ts-dedent";
import { defineConfig } from "vitest/config";
import { createDurationShardSequencer } from "../../tools/test/vitest-duration-sequencer";
import { wranglerShardEstimates } from "../../tools/test/vitest-shard-estimates";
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
		// Balance CI shards by estimated duration rather than file count.
		sequence: {
			sequencer: createDurationShardSequencer(wranglerShardEstimates),
		},
		retry: 0,
		include: ["**/__tests__/**/*.test.ts", "**/__tests__/**/*.test.tsx"],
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
