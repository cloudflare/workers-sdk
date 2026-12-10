import { test, vi } from "vitest";
import { parseProjectOptions, warnLegacyPoolOptions } from "../src/pool/config";
import type { Logger } from "@cloudflare/workers-utils";
import type { TestProject } from "vitest/node";

function createProject() {
	const warn = vi.fn();
	const logger = { warn, once: { warn } } as unknown as Logger;
	const project = {
		name: "synthetic",
		config: { root: process.cwd() },
		vite: { config: { mode: "test", envDir: false } },
	} as unknown as TestProject;
	return { logger, project, warn };
}

test("warns about removed and unknown options without exposing their values", async ({
	expect,
}) => {
	const { logger, project, warn } = createProject();
	const result = await parseProjectOptions(
		project,
		{
			main: "./src/index.ts",
			remoteBindings: false,
			isolatedStorage: true,
			singleWorker: true,
			unknwonOption: "synthetic-secret",
		},
		logger
	);
	expect(result.main).toBe("./src/index.ts");
	expect(result).not.toHaveProperty("isolatedStorage");
	expect(result).not.toHaveProperty("singleWorker");
	expect(warn).toHaveBeenCalledTimes(3);
	expect(warn).toHaveBeenCalledWith(
		expect.stringContaining("removed `isolatedStorage`")
	);
	expect(warn).toHaveBeenCalledWith(
		expect.stringContaining("removed `singleWorker`")
	);
	expect(warn).toHaveBeenCalledWith(
		expect.stringContaining('unknown option "unknwonOption"')
	);
	expect(warn.mock.calls.flat().join(" ")).not.toContain("synthetic-secret");
});

test("keeps miniflare.cache as a deprecated alias and prefers cacheAPI", async ({
	expect,
}) => {
	const { logger, project, warn } = createProject();
	const alias = await parseProjectOptions(
		project,
		{
			remoteBindings: false,
			miniflare: { cache: false },
		},
		logger
	);
	expect(alias.miniflare?.cacheAPI).toBe(false);
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining("`miniflare.cache` is deprecated")
	);
	warn.mockClear();
	const explicit = await parseProjectOptions(
		project,
		{
			remoteBindings: false,
			miniflare: { cache: false, cacheAPI: true },
		},
		logger
	);
	expect(explicit.miniflare?.cacheAPI).toBe(true);
	await parseProjectOptions(
		project,
		{ remoteBindings: false, miniflare: { cacheAPI: true } },
		logger
	);
	expect(warn).toHaveBeenCalledTimes(1);
});

test("points legacy pool options to cloudflareTest", ({ expect }) => {
	const { logger, warn } = createProject();
	expect(warnLegacyPoolOptions({ poolOptions: { threads: {} } }, logger)).toBe(
		false
	);
	expect(warnLegacyPoolOptions({ poolOptions: { workers: {} } }, logger)).toBe(
		true
	);
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining("cloudflareTest({ ... })")
	);
});
