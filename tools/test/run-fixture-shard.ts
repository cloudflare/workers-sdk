import assert from "node:assert";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { getFixtureShard, parseFixtureShardArgs } from "./fixture-shard.mts";

if (import.meta.main) {
	const { shard, group } = parseFixtureShardArgs();
	const root = path.resolve(import.meta.dirname, "../..");
	const fixtures = getFixtureShard(root, shard, process.platform, group);
	console.log(
		`Fixture group ${group}, shard ${shard}:\n${fixtures.join("\n")}`
	);
	// Use pnpm's Node entry point rather than a shell or Windows .cmd shim.
	// eslint-disable-next-line turbo/no-undeclared-env-vars -- pnpm provides this entry point to the root script, which runs outside Turbo
	const pnpmPath = process.env.npm_execpath;
	assert(pnpmPath, "Run this script with pnpm run test:ci:fixtures");
	const result = spawnSync(
		process.execPath,
		[
			pnpmPath,
			"run",
			"test:ci",
			"--summarize",
			"--concurrency=3",
			"--log-order=stream",
			...fixtures.map((fixture) => `--filter=${fixture}`),
		],
		{ cwd: root, stdio: "inherit" }
	);
	if (result.error) {
		throw result.error;
	}
	process.exit(result.status ?? 1);
}
