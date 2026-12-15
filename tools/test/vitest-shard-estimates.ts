import estimates from "./vitest-shard-estimates.json" with { type: "json" };
import type { ShardEstimates } from "./vitest-duration-sequencer.ts";

// Vitest test durations from CI runtime shards, regenerated every two weeks
// from recent CI runs by `.github/workflows/refresh-shard-estimates.yml`.
// Overheads are each package's Vitest import, setup, and transform share.
// Estimates only affect balance: every file is always assigned to exactly one
// shard.
//
// Windows gets its own tables because per-file costs differ by OS. For example,
// Miniflare's browser tests took 196s on macOS and 53s on Windows, while its
// stream tests took 34s and 113s. Linux and macOS use the macOS tables.

// `CI_OS` is a global Turbo env var, so changing it also changes the task hash.
const os = process.env.CI_OS === "Windows" ? "Windows" : "macOS";

export const wranglerShardEstimates: ShardEstimates = estimates.wrangler[os];

export const miniflareShardEstimates: ShardEstimates = estimates.miniflare[os];
