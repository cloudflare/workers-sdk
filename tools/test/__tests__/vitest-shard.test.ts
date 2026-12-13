import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";
import { createVitest } from "vitest/node";
import { wranglerShardEstimates } from "../vitest-shard-estimates";
import { getVitestShard } from "../vitest-shard.cjs";

describe("getVitestShard", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("leaves local runs unsharded", ({ expect }) => {
		vi.stubEnv("CI_TEST_SHARD", undefined);
		expect(getVitestShard()).toBeUndefined();
	});

	it("reads the complete index and count from CI", ({ expect }) => {
		vi.stubEnv("CI_TEST_SHARD", "2/3");
		expect(getVitestShard()).toBe("2/3");
	});

	it.for([
		"",
		"0/2",
		"3/2",
		"1/0",
		"1/-2",
		"1.5/2",
		"1/2/3",
		"1/9007199254740992",
	])("rejects invalid configuration (%s)", (shard, { expect }) => {
		expect(() => getVitestShard(shard)).toThrow();
	});

	it.for(["miniflare", "wrangler"])(
		"partitions the real %s configuration without omitting or duplicating files",
		async (pkg, { expect }) => {
			const root = path.resolve(__dirname, "../../../packages", pkg);
			for (const count of [2, 3, 4, 5, 7]) {
				const partitions: string[][] = [];
				let allFiles: string[] = [];
				const shards = [
					undefined,
					...Array.from(
						{ length: count },
						(_, index) => `${index + 1}/${count}`
					),
				];
				for (const shard of shards) {
					vi.stubEnv("CI_TEST_SHARD", shard);
					const ctx = await createVitest({ root });
					try {
						const files = await ctx.globTestSpecifications();
						if (shard === undefined) {
							expect(ctx.config.shard).toBeUndefined();
							allFiles = files.map((file) => file.moduleId);
						} else {
							expect(ctx.config.shard).toEqual({
								index: Number(shard[0]),
								count,
							});
							const Sequencer = ctx.config.sequence.sequencer;
							partitions.push(
								(await new Sequencer(ctx).shard(files)).map(
									(file) => file.moduleId
								)
							);
						}
					} finally {
						await ctx.close();
					}
				}
				expect(allFiles.length).toBeGreaterThan(0);
				expect(partitions.flat().sort()).toEqual(allFiles.sort());
				expect(new Set(partitions.flat()).size).toBe(allFiles.length);
			}
		}
	);

	// A renamed or deleted file silently falls back to the default estimate.
	it.for([undefined, "Windows"])(
		"lists only existing test files in the estimates (CI_OS=%s)",
		async (os, { expect }) => {
			vi.stubEnv("CI_OS", os);
			vi.resetModules();
			const estimates = await import("../vitest-shard-estimates");
			for (const [pkg, { testSeconds }] of [
				["miniflare", estimates.miniflareShardEstimates],
				["wrangler", estimates.wranglerShardEstimates],
			] as const) {
				const root = path.resolve(__dirname, "../../../packages", pkg);
				const missing = Object.keys(testSeconds).filter(
					(file) => !existsSync(path.join(root, file))
				);
				expect(missing).toEqual([]);
			}
		}
	);

	it("spreads the slowest Wrangler files across shards", async ({ expect }) => {
		const root = path.resolve(__dirname, "../../../packages/wrangler");
		const slowest = Object.entries(wranglerShardEstimates.testSeconds)
			.sort(([, a], [, b]) => b - a)
			.slice(0, 4)
			// Vitest module IDs use forward slashes on every OS.
			.map(([file]) => path.join(root, file).replaceAll(path.sep, "/"));
		const owners: number[] = [];
		for (const index of [1, 2, 3, 4]) {
			vi.stubEnv("CI_TEST_SHARD", `${index}/4`);
			const ctx = await createVitest({ root });
			try {
				const Sequencer = ctx.config.sequence.sequencer;
				const shard = await new Sequencer(ctx).shard(
					await ctx.globTestSpecifications()
				);
				const files = new Set(shard.map((file) => file.moduleId));
				owners.push(
					...slowest.filter((file) => files.has(file)).map(() => index)
				);
			} finally {
				await ctx.close();
			}
		}
		expect(owners.sort()).toEqual([1, 2, 3, 4]);
	});
});
