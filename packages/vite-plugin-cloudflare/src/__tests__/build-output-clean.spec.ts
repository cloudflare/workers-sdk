import * as fs from "node:fs";
import * as path from "node:path";
import {
	BUILD_OUTPUT_ROOT,
	getRootConfigPath,
	getContainerDir,
	getWorkerBundleDir,
	getWorkerDir,
} from "@cloudflare/build-output-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createBuilder, resolveConfig } from "vite";
import { beforeEach, test, vi } from "vitest";
import { cloudflare } from "../index";
import type { InlineConfig, Plugin } from "vite";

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

function getInlineConfig(plugins: Plugin[] = []): InlineConfig {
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

test("keeps output built by an earlier `buildApp` hook and cleans the rest", async ({
	expect,
}) => {
	// Frameworks can build environments in their own `buildApp` hook, which can run before ours.
	const frameworkPlugin: Plugin = {
		name: "framework",
		buildApp: {
			order: "pre",
			async handler(builder) {
				for (const environment of Object.values(builder.environments)) {
					if (environment.name !== "client") {
						await builder.build(environment);
					}
				}
			},
		},
	};
	// Left by a previous build for a Worker and a Container that have since been removed.
	const removedWorkerDir = getWorkerDir(process.cwd(), "removed");
	const removedContainerDir = getContainerDir(process.cwd(), "removed");
	for (const dir of [removedWorkerDir, removedContainerDir]) {
		fs.mkdirSync(dir, { recursive: true });
	}

	const builder = await createBuilder(getInlineConfig([frameworkPlugin]), null);
	await builder.buildApp();

	expect(fs.readdirSync(getWorkerBundleDir(process.cwd()))).toContain(
		"index.mjs"
	);
	expect(fs.existsSync(staleFile)).toBe(false);
	expect(fs.existsSync(removedWorkerDir)).toBe(false);
	expect(fs.existsSync(removedContainerDir)).toBe(false);
});
