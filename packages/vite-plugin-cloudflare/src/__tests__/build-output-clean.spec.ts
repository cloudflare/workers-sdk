import * as fs from "node:fs";
import * as path from "node:path";
import {
	BUILD_OUTPUT_ROOT,
	getRootConfigPath,
} from "@cloudflare/build-output-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createBuilder, resolveConfig } from "vite";
import { beforeEach, test, vi } from "vitest";
import { cloudflare } from "../index";
import type { InlineConfig, PluginOption } from "vite";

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

function getInlineConfig(plugins: PluginOption[] = []): InlineConfig {
	return {
		root: process.cwd(),
		configFile: false,
		logLevel: "silent",
		plugins: [...plugins, cloudflare({ types: { generate: false } })],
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
	// The clean runs before the build, so it leaves the new output in place.
	expect(fs.existsSync(getRootConfigPath(process.cwd()))).toBe(true);
});

test("cleans the Build Output directory before other plugins' pre buildApp hooks", async ({
	expect,
}) => {
	const frameworkFile = path.join(BUILD_OUTPUT_ROOT, "framework.txt");
	// Listed before `cloudflare()`, so its `pre` hook would run first if ours were not `enforce: "pre"`.
	const frameworkPlugin: PluginOption = {
		name: "framework",
		buildApp: {
			order: "pre",
			async handler() {
				fs.mkdirSync(BUILD_OUTPUT_ROOT, { recursive: true });
				fs.writeFileSync(frameworkFile, "written by a framework");
			},
		},
	};

	const builder = await createBuilder(getInlineConfig([frameworkPlugin]), null);
	await builder.buildApp();

	expect(fs.existsSync(staleFile)).toBe(false);
	expect(fs.existsSync(frameworkFile)).toBe(true);
});
