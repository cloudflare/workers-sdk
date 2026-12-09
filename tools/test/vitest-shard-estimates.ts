import type { ShardEstimates } from "./vitest-duration-sequencer.ts";

// Vitest test durations from CI runtime shards. Overheads come from each
// package's Vitest import, setup, and transform share. Estimates only affect
// balance: every file is always assigned to exactly one shard. Refresh them
// when shards drift apart.
//
// Windows gets its own tables because per-file costs differ by OS. For example,
// Miniflare's browser tests took 196s on macOS and 53s on Windows, while its
// stream tests took 34s and 113s. Linux and macOS use the macOS tables.

// macOS runtime shards of CI run 47846224206 (2026-12-07).
const wranglerMacOSEstimates: ShardEstimates = {
	defaultTestSeconds: 0.3,
	fileOverheadSeconds: 6,
	testSeconds: {
		"src/__tests__/type-generation.test.ts": 53,
		"src/__tests__/preview.test.ts": 45,
		"src/__tests__/dev.test.ts": 38,
		"src/__tests__/containers/deploy.test.ts": 27,
		"src/__tests__/kv/local.test.ts": 25,
		"src/__tests__/dev/remote-bindings.test.ts": 23,
		"src/__tests__/api/startDevWorker/LocalRuntimeController.test.ts": 22,
		"src/__tests__/deploy/config-args-merging.test.ts": 18,
		"src/__tests__/middleware.test.ts": 18,
		"src/__tests__/r2/local.test.ts": 17,
		"src/__tests__/workflows.test.ts": 15,
		"src/__tests__/agents-skills-install.test.ts": 12,
		"src/__tests__/ai-search.test.ts": 12,
		"src/__tests__/flagship.test.ts": 12,
		"src/__tests__/r2/bucket.test.ts": 12,
		"src/__tests__/deploy/legacy-assets.test.ts": 11,
		"src/__tests__/pages/pages.test.ts": 11,
		"src/__tests__/versions/versions.upload.test.ts": 11,
		"src/__tests__/utils/retry.test.ts": 10,
		"src/__tests__/dev/artifacts-local.test.ts": 9,
		"src/__tests__/api/startDevWorker/BundleController.test.ts": 8,
		"src/__tests__/queues/queues.test.ts": 8,
		"src/__tests__/deploy/assets.test.ts": 7,
		"src/__tests__/pages/deploy.test.ts": 7,
		"src/__tests__/versions/versions.deploy.test.ts": 7,
		"src/__tests__/api/startDevWorker/MultiworkerRuntimeController.test.ts": 6,
		"src/__tests__/d1/export.test.ts": 6,
		"src/__tests__/pages/project-upload.test.ts": 6,
		"src/__tests__/deploy/core.test.ts": 5,
	},
};

// macOS runtime shards of CI run 47846224206 (2026-12-07).
const miniflareMacOSEstimates: ShardEstimates = {
	defaultTestSeconds: 1.4,
	fileOverheadSeconds: 3,
	testSeconds: {
		"test/plugins/browser/index.spec.ts": 196,
		"test/plugins/artifacts/index.spec.ts": 141,
		"test/plugins/browser/quick-actions.spec.ts": 85,
		"test/plugins/local-explorer/email.spec.ts": 77,
		"test/index.spec.ts": 68,
		"test/plugins/artifacts/contract.spec.ts": 41,
		"test/storage-owner.spec.ts": 41,
		"test/plugins/images/index.spec.ts": 38,
		"test/plugins/artifacts/https-import.spec.ts": 35,
		"test/plugins/do/index.spec.ts": 35,
		"test/plugins/stream/index.spec.ts": 34,
		"test/plugins/workflows/index.spec.ts": 33,
		"test/dev-registry.spec.ts": 32,
		"test/plugins/local-explorer/aggregation.spec.ts": 29,
		"test/plugins/email/index.spec.ts": 24,
		"test/plugins/workflows/exports.spec.ts": 24,
		"test/plugins/flagship/index.spec.ts": 23,
		"test/plugins/artifacts/git-client.spec.ts": 22,
		"test/plugins/queues/index.spec.ts": 22,
		"test/plugins/artifacts/lifecycle.spec.ts": 21,
		"test/plugins/core/proxy/client.spec.ts": 20,
		"test/plugins/d1/jsrpc.spec.ts": 17,
		"test/plugins/local-explorer/do.spec.ts": 17,
		"test/plugins/r2/index.spec.ts": 17,
		"test/plugins/d1/index.spec.ts": 16,
		"test/http/fetch.spec.ts": 13,
		"test/plugins/artifacts/event-delivery.spec.ts": 12,
		"test/plugins/core/inspector-proxy/index.spec.ts": 12,
		"test/plugins/core/observability.spec.ts": 12,
		"test/plugins/assets/index.spec.ts": 11,
		"test/plugins/core/modules.spec.ts": 11,
		"test/plugins/browser/install.spec.ts": 10,
	},
};

// Windows runtime shards of CI run 47865996161 (2026-12-07).
const wranglerWindowsEstimates: ShardEstimates = {
	defaultTestSeconds: 0.7,
	fileOverheadSeconds: 3.4,
	testSeconds: {
		"src/__tests__/api/startDevWorker/LocalRuntimeController.test.ts": 44,
		"src/__tests__/middleware.test.ts": 42,
		"src/__tests__/dev/remote-bindings.test.ts": 38,
		"src/__tests__/kv/local.test.ts": 33,
		"src/__tests__/containers/deploy.test.ts": 31,
		"src/__tests__/r2/local.test.ts": 22,
		"src/__tests__/type-generation.test.ts": 21,
		"src/__tests__/flagship.test.ts": 20,
		"src/__tests__/deploy/legacy-assets.test.ts": 19,
		"src/__tests__/preview.test.ts": 14,
		"src/__tests__/dev/artifacts-local.test.ts": 14,
		"src/__tests__/workflows.test.ts": 14,
		"src/__tests__/build-output.test.ts": 13,
		"src/__tests__/deploy/environments.test.ts": 11,
		"src/__tests__/pages/pages.test.ts": 11,
		"src/__tests__/deploy/config-args-merging.test.ts": 10,
		"src/__tests__/middleware.scheduled.test.ts": 10,
		"src/__tests__/pages/project-upload.test.ts": 10,
		"src/__tests__/utils/retry.test.ts": 9,
		"src/__tests__/deploy/routes.test.ts": 9,
		"src/__tests__/api/startDevWorker/BundleController.test.ts": 9,
		"src/__tests__/dev.test.ts": 8,
		"src/__tests__/versions/versions.upload.test.ts": 7,
		"src/__tests__/agents-skills-install.test.ts": 7,
		"src/__tests__/profiles.test.ts": 7,
		"src/__tests__/api/startDevWorker/MultiworkerRuntimeController.test.ts": 6,
		"src/__tests__/d1/export.test.ts": 6,
		"src/__tests__/api/startDevWorker/ConfigController.test.ts": 6,
		"src/__tests__/pages/deploy.test.ts": 6,
		"src/__tests__/deploy/build.test.ts": 5,
		"src/__tests__/pages/pages-deployment-tail.test.ts": 5,
		"src/__tests__/deploy/assets.test.ts": 5,
	},
};

// Windows runtime shards of CI run 47865996161 (2026-12-07).
const miniflareWindowsEstimates: ShardEstimates = {
	defaultTestSeconds: 2.1,
	fileOverheadSeconds: 2.3,
	testSeconds: {
		"test/plugins/stream/index.spec.ts": 113,
		"test/plugins/artifacts/index.spec.ts": 96,
		"test/plugins/local-explorer/email.spec.ts": 76,
		"test/index.spec.ts": 70,
		"test/dev-registry.spec.ts": 57,
		"test/plugins/browser/index.spec.ts": 53,
		"test/plugins/artifacts/https-import.spec.ts": 44,
		"test/plugins/d1/jsrpc.spec.ts": 37,
		"test/storage-owner.spec.ts": 36,
		"test/plugins/workflows/index.spec.ts": 36,
		"test/plugins/email/index.spec.ts": 36,
		"test/plugins/flagship/index.spec.ts": 29,
		"test/plugins/workflows/exports.spec.ts": 29,
		"test/plugins/images/index.spec.ts": 29,
		"test/plugins/do/index.spec.ts": 28,
		"test/plugins/core/proxy/client.spec.ts": 27,
		"test/plugins/ratelimit/index.spec.ts": 27,
		"test/plugins/local-explorer/scheduled.spec.ts": 26,
		"test/plugins/artifacts/lifecycle.spec.ts": 23,
		"test/plugins/core/cdn-cgi-image.spec.ts": 19,
		"test/plugins/browser/quick-actions.spec.ts": 19,
		"test/plugins/artifacts/event-delivery.spec.ts": 18,
		"test/plugins/local-explorer/aggregation.spec.ts": 17,
		"test/plugins/local-explorer/flagship.spec.ts": 16,
		"test/plugins/artifacts/git-client.spec.ts": 16,
		"test/plugins/artifacts/contract.spec.ts": 16,
		"test/plugins/local-explorer/d1.spec.ts": 16,
		"test/plugins/r2/s3.spec.ts": 15,
		"test/plugins/core/observability.spec.ts": 15,
		"test/plugins/kv/index.spec.ts": 14,
		"test/plugins/queues/index.spec.ts": 13,
		"test/plugins/r2/index.spec.ts": 12,
		"test/plugins/local-explorer/kv.spec.ts": 12,
		"test/plugins/core/inspector-proxy/index.spec.ts": 11,
		"test/plugins/core/index.spec.ts": 11,
		"test/plugins/kv/sites.spec.ts": 11,
		"test/plugins/shared/remote-bindings-access-warning.spec.ts": 11,
		"test/plugins/d1/index.spec.ts": 11,
		"test/plugins/browser/install.spec.ts": 10,
	},
};

// `CI_OS` is a global Turbo env var, so changing it also changes the task hash.
const isWindows = process.env.CI_OS === "Windows";

export const wranglerShardEstimates = isWindows
	? wranglerWindowsEstimates
	: wranglerMacOSEstimates;

export const miniflareShardEstimates = isWindows
	? miniflareWindowsEstimates
	: miniflareMacOSEstimates;
