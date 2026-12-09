import assert from "node:assert";
import path from "node:path";
import { BaseSequencer } from "vitest/node";
import type { TestSpecification } from "vitest/node";

/** Estimated cost of running each test file in one shard. */
export interface ShardEstimates {
	/** Import, setup, and transform time every file pays before its tests run. */
	fileOverheadSeconds: number;
	/** Test time for files not listed in `testSeconds`. */
	defaultTestSeconds: number;
	/** Test time of the slowest files, keyed by path relative to the Vitest root. */
	testSeconds: Record<string, number>;
}

/**
 * Create a Vitest sequencer that balances CI shards by estimated duration.
 *
 * Vitest's default sharding splits files evenly by count after sorting them by
 * path hash, so one shard can collect several of the slowest files. This
 * assigns files longest first to the shard with the least estimated work.
 * Every shard computes the same assignment, so the shards stay disjoint and
 * complete; estimates only affect balance.
 *
 * @param estimates Per-file costs, usually read from a CI run's Vitest report.
 * @returns A sequencer class for `test.sequence.sequencer`.
 */
export function createDurationShardSequencer(estimates: ShardEstimates) {
	return class DurationShardSequencer extends BaseSequencer {
		override async shard(
			files: TestSpecification[]
		): Promise<TestSpecification[]> {
			const { root, shard } = this.ctx.config;
			assert(shard, "shard() requires a shard configuration");
			const costed = files
				.map((spec) => {
					const key = path
						.relative(root, spec.moduleId)
						.split(path.sep)
						.join("/");
					const testSeconds =
						estimates.testSeconds[key] ?? estimates.defaultTestSeconds;
					return {
						cost: estimates.fileOverheadSeconds + testSeconds,
						key,
						spec,
					};
				})
				.sort((a, b) => b.cost - a.cost || (a.key < b.key ? -1 : 1));
			const loads = new Array<number>(shard.count).fill(0);
			const shards = Array.from(
				{ length: shard.count },
				(): TestSpecification[] => []
			);
			for (const { cost, spec } of costed) {
				const lightest = loads.indexOf(Math.min(...loads));
				loads[lightest] += cost;
				shards[lightest].push(spec);
			}
			return shards[shard.index - 1];
		}
	};
}
