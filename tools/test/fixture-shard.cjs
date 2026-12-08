// eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS runs with plain Node before dependencies are installed
const assert = require("node:assert");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
const { existsSync, readFileSync, readdirSync } = require("node:fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
const path = require("node:path");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
const { parseArgs } = require("node:util");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
const { parseTestShard } = require("./vitest-shard.cjs");

// Fixtures that took 20s or more on Windows, the slowest fixture runner, in
// uncached CI run 48061561907 (2026-12-08). dev-registry runs in its own group.
// Unlisted fixtures default to 10s, near the 8s mean of those that ran there.
// Estimates only affect scheduling; every eligible package is always assigned.
/** @type {Record<string, number>} */
const estimatedSeconds = {
	"dev-registry": 250,
	"entrypoints-rpc-tests": 116,
	"vitest-plugin-examples": 114,
	"worker-logs": 97,
	"create-test-server-example": 48,
	"get-platform-proxy": 45,
	"workers-with-assets-spa": 45,
	"workers-with-assets-static-routing": 40,
	"pages-workerjs-app": 31,
	"workers-with-assets-and-service-bindings": 30,
	"node-env": 27,
	"ratelimit-app": 26,
	"durable-objects-exports-app": 24,
	"browser-run": 23,
	"redirected-config-worker": 22,
	"import-npm": 22,
	"worker-app": 22,
	workflow: 21,
	"unbound-durable-object": 20,
};

/**
 * Assign all fixture packages with CI tests to disjoint, deterministic shards.
 * Whole packages preserve custom test scripts, including multi-project suites.
 *
 * @param {string} root Workspace root containing the fixtures directory.
 * @param {string} shard One-based shard index and count, e.g. `1/2`.
 * @param {NodeJS.Platform} [platform] Runner platform; retains the existing Linux Browser Run exclusion.
 * @param {"all" | "dev-registry" | "remaining"} [group] CI runs dev-registry independently so it cannot sit behind other fixtures.
 * @returns {string[]} Relative package paths to select with Turbo filters.
 */
function getFixtureShard(
	root,
	shard,
	platform = process.platform,
	group = "all"
) {
	const { index, count } = parseTestShard(shard);

	const fixtures = readdirSync(path.join(root, "fixtures"), {
		withFileTypes: true,
	})
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => {
			const manifestPath = path.join(root, "fixtures", name, "package.json");
			// Some fixture directories (e.g. Python Workers) are not pnpm packages.
			if (!existsSync(manifestPath)) {
				return false;
			}
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
			return (
				manifest.scripts?.["test:ci"] !== undefined &&
				!(
					platform === "linux" &&
					(name === "browser-run" || name === "browser-run-quick-actions")
				)
			);
		})
		.filter((name) =>
			group === "all"
				? true
				: group === "dev-registry"
					? name === "dev-registry"
					: name !== "dev-registry"
		);
	/** @param {string} name */
	const duration = (name) => estimatedSeconds[name] ?? 10;
	fixtures.sort(
		(a, b) => duration(b) - duration(a) || a.localeCompare(b, "en")
	);

	/** @type {string[][]} */
	const shards = Array.from({ length: count }, () => []);
	const totals = Array.from({ length: count }, () => 0);
	for (const fixture of fixtures) {
		const lightest = totals.indexOf(Math.min(...totals));
		shards[lightest].push(`./fixtures/${fixture}`);
		totals[lightest] += duration(fixture);
	}
	const selected = shards[index - 1];
	assert(selected.length > 0, "Fixture shard has no CI tests");
	return selected;
}

/**
 * List the pnpm `--filter` selectors that install only what a fixture shard
 * needs: its fixtures, their workspace dependencies, and the root tooling.
 * `/**` also selects workspace projects nested inside a fixture, such as the
 * auxiliary workers that `vitest-plugin-examples` builds with `cf build`.
 * Most fixtures import `fixtures/shared` by relative path without declaring
 * it, so it is always included.
 *
 * @param {string[]} fixtures Relative package paths from `getFixtureShard`.
 * @returns {string[]} Selectors for `pnpm install --filter`.
 */
function getFixtureInstallFilters(fixtures) {
	return [
		...[...fixtures, "./fixtures/shared"].map(
			(fixture) => `{${fixture}/**}...`
		),
		"@cloudflare/workers-sdk",
	];
}

/**
 * Parse the `--shard` and `--group` arguments of the fixture shard scripts. The
 * install filter and the test run share this, so they always pick the same
 * fixtures.
 *
 * @param {string[]} [args] Command-line arguments after the script path.
 * @returns {{ shard: string, group: "all" | "dev-registry" | "remaining" }}
 */
function parseFixtureShardArgs(args = process.argv.slice(2)) {
	const { values } = parseArgs({
		args,
		options: { shard: { type: "string" }, group: { type: "string" } },
	});
	assert(values.shard, "Expected --shard=<index>/<count>");
	const group = values.group ?? "all";
	assert(
		group === "all" || group === "dev-registry" || group === "remaining",
		"Expected --group=all, dev-registry, or remaining"
	);
	return { shard: values.shard, group };
}

// Prints the install selectors for a shard, for CI to pass to pnpm before
// dependencies (including `esbuild-register`) are installed.
if (require.main === module) {
	const { shard, group } = parseFixtureShardArgs();
	const root = path.resolve(__dirname, "../..");
	const fixtures = getFixtureShard(root, shard, process.platform, group);
	console.log(getFixtureInstallFilters(fixtures).join(" "));
}

exports.getFixtureInstallFilters = getFixtureInstallFilters;
exports.getFixtureShard = getFixtureShard;
exports.parseFixtureShardArgs = parseFixtureShardArgs;
