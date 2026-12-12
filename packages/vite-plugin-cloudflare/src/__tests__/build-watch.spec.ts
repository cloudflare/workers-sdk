import * as fs from "node:fs";
import * as path from "node:path";
import {
	getWorkerBundleDir,
	getWorkerConfigPath,
} from "@cloudflare/build-output-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createBuilder } from "vite";
import { afterEach, beforeEach, test, vi } from "vitest";
import { cloudflare } from "../index";

vi.mock("@cloudflare/containers-shared", async (importOriginal) => ({
	...(await importOriginal()),
	buildAndWriteContainerOutput: vi.fn(),
}));

runInTempDir();

const watchers: { close(): Promise<void> | void }[] = [];

beforeEach(() => {
	fs.writeFileSync(
		"cloudflare.config.ts",
		`export default { worker: {
			name: "build-watch",
			entrypoint: "./worker.ts",
			compatibilityDate: "2024-12-30",
		} };`
	);
	fs.writeFileSync(
		"worker.ts",
		`export default { fetch() { return new Response("ok"); } };`
	);
});

afterEach(async () => {
	await Promise.all(watchers.splice(0).map((watcher) => watcher.close()));
});

test("writes the Worker Build Output when building in watch mode", async ({
	expect,
}) => {
	const builder = await createBuilder(
		{
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			build: { watch: {} },
			plugins: [cloudflare({ types: { generate: false } })],
		},
		null
	);

	// In watch mode `builder.build()` resolves with a watcher before the first bundle is written
	const build = builder.build.bind(builder);
	builder.build = async (environment) => {
		const result = await build(environment);
		if (result && "close" in result) {
			watchers.push(result);
		}
		return result;
	};

	// `vite build --watch` should keep running rather than fail on the first build
	await expect(builder.buildApp()).resolves.toBeUndefined();

	const workerConfigPath = getWorkerConfigPath(process.cwd(), "default");
	expect(fs.existsSync(workerConfigPath)).toBe(true);
	const workerConfig = JSON.parse(fs.readFileSync(workerConfigPath, "utf-8"));
	expect(
		fs.existsSync(
			path.join(
				getWorkerBundleDir(process.cwd(), "default"),
				workerConfig.manifest.mainModule
			)
		)
	).toBe(true);
});
