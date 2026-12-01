import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const packagesRoot = path.resolve(__dirname, "../../packages");
const minimumTypeScript = "5.8.3";
// eslint-disable-next-line turbo/no-undeclared-env-vars -- pnpm provides this entry point to the root script, which runs outside Turbo
const pnpm = process.env.npm_execpath;
assert(pnpm, "Run this check with pnpm run test:packed-types");

function runNode(args: string[], cwd: string): void {
	execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
}

function writeJson(file: string, value: object): void {
	writeFileSync(file, JSON.stringify(value, null, 2));
}

const scratchRoot = mkdtempSync(
	path.join(tmpdir(), "workers-sdk-packed-types-")
);
try {
	const tarballs: Record<string, string> = {};
	for (const [directory, name] of [
		["miniflare", "miniflare"],
		["wrangler", "wrangler"],
		["kv-asset-handler", "@cloudflare/kv-asset-handler"],
		["unenv-preset", "@cloudflare/unenv-preset"],
		["workers-utils", "@cloudflare/workers-utils"],
	]) {
		const tarball = path.join(scratchRoot, `${directory}.tgz`);
		execFileSync(
			process.execPath,
			[pnpm, "pack", "--config.ignore-scripts=true", "--out", tarball],
			{
				cwd: path.join(packagesRoot, directory),
				stdio: ["ignore", "ignore", "inherit"],
			}
		);
		tarballs[name] = `file:../${directory}.tgz`;
	}

	for (const { name, lib, source } of [
		{
			name: "miniflare",
			lib: ["ES2022"],
			source: `import type { MiniflareOptions } from "miniflare";
export type Options = MiniflareOptions;`,
		},
		{
			name: "wrangler",
			lib: ["ESNext", "DOM", "DOM.Iterable"],
			source: `import type { GetPlatformProxyOptions } from "wrangler";
export const options: GetPlatformProxyOptions = {};`,
		},
	]) {
		const consumerRoot = path.join(scratchRoot, name);
		mkdirSync(consumerRoot);
		writeJson(path.join(consumerRoot, "package.json"), {
			private: true,
			dependencies: { [name]: tarballs[name] },
			devDependencies: {
				"@types/node": "22.15.17",
				typescript: minimumTypeScript,
			},
		});
		writeJson(path.join(consumerRoot, "pnpm-workspace.yaml"), {
			overrides:
				name === "wrangler"
					? Object.fromEntries(
							Object.entries(tarballs)
								.filter(([dependency]) => dependency !== name)
								.map(([dependency, tarball]) => [
									`wrangler>${dependency}`,
									tarball,
								])
						)
					: {},
		});
		runNode([pnpm, "install", "--ignore-scripts"], consumerRoot);
		for (const extension of ["mts", "cts"]) {
			writeFileSync(path.join(consumerRoot, `consumer.${extension}`), source);
		}
		for (const { module, moduleResolution, files } of [
			{
				module: "NodeNext",
				moduleResolution: "NodeNext",
				files: ["consumer.mts", "consumer.cts"],
			},
			{
				module: "ESNext",
				moduleResolution: "Bundler",
				files: ["consumer.mts"],
			},
		]) {
			writeJson(path.join(consumerRoot, "tsconfig.json"), {
				compilerOptions: {
					target: "ES2022",
					module,
					moduleResolution,
					lib,
					types: ["node"],
					strict: true,
					skipLibCheck: false,
					noEmit: true,
				},
				files,
			});
			for (const [version, compiler] of [
				[
					minimumTypeScript,
					path.join(consumerRoot, "node_modules/typescript/bin/tsc"),
				],
				["workspace", require.resolve("typescript/bin/tsc")],
			]) {
				console.log(
					`Checking packed ${name} with TypeScript ${version} (${moduleResolution})`
				);
				runNode([compiler, "--project", "tsconfig.json"], consumerRoot);
			}
		}
	}
} finally {
	// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- clean up the isolated tarball consumers
	rmSync(scratchRoot, { recursive: true, force: true, maxRetries: 3 });
}
