import * as fs from "node:fs";
import * as path from "node:path";
import { BUILD_OUTPUT_ROOT } from "@cloudflare/build-output-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { build, createBuilder, resolveConfig } from "vite";
import { beforeEach, test, vi } from "vitest";
import { cloudflare } from "../index";
import type { InlineConfig } from "vite";

vi.mock("@cloudflare/containers-shared", async (importOriginal) => ({
	...(await importOriginal()),
	buildAndWriteContainerOutput: vi.fn(),
}));

runInTempDir();

let staleFile: string;

beforeEach(() => {
	fs.writeFileSync(
		"cloudflare.config.ts",
		`export default { worker: {
			name: "build-output-clean",
			entrypoint: "./worker.ts",
			compatibilityDate: "2024-12-30",
		} };`
	);
	fs.writeFileSync(
		"worker.ts",
		`export default { fetch() { return new Response("ok"); } };`
	);
	staleFile = path.join(BUILD_OUTPUT_ROOT, "stale.txt");
	fs.mkdirSync(path.dirname(staleFile), { recursive: true });
	fs.writeFileSync(staleFile, "left by a previous build");
});

function getInlineConfig(): InlineConfig {
	return {
		root: process.cwd(),
		configFile: false,
		logLevel: "silent",
		plugins: [cloudflare({ types: { generate: false } })],
	};
}

test("does not clean the Build Output directory when the config is only resolved for a build", async ({
	expect,
}) => {
	// Tools such as Vite+ `vp lint` resolve the config with the `build` command without building.
	await resolveConfig(getInlineConfig(), "build");

	expect(fs.existsSync(staleFile)).toBe(true);
});

test("cleans the Build Output directory when the app is built", async ({
	expect,
}) => {
	const builder = await createBuilder(getInlineConfig(), null);
	await builder.buildApp();

	expect(fs.existsSync(staleFile)).toBe(false);
});

test("cleans the Build Output directory when building without the app builder", async ({
	expect,
}) => {
	// `vite.build()` builds a single client environment without calling `buildApp`.
	fs.writeFileSync("index.html", "<!doctype html>");
	await build(getInlineConfig());

	expect(fs.existsSync(staleFile)).toBe(false);
});
