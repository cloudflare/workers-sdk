import { symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { resolveInstalledPackage } from "../src/package-resolution";

function workspacePaths(): string[] {
	return [
		resolve("apps/worker/node_modules"),
		resolve("apps/node_modules"),
		resolve("node_modules"),
	];
}

describe("resolveInstalledPackage", () => {
	runInTempDir();

	it.for(["wrangler", "@cloudflare/vite-plugin"])(
		"returns the directory and manifest for %s",
		async (packageName, { expect }) => {
			const packageJson = {
				name: packageName,
				version: "1.0.0",
				bin: { cli: "bin/cli.js" },
				exports: { ".": "./index.js" },
			};
			await seed({
				[`node_modules/${packageName}/package.json`]:
					JSON.stringify(packageJson),
			});

			expect(
				resolveInstalledPackage([resolve("node_modules")], packageName)
			).toEqual({
				directory: resolve("node_modules", packageName),
				packageJson,
			});
		}
	);

	it("finds a package hoisted to the listed workspace root", async ({
		expect,
	}) => {
		await seed({
			"node_modules/wrangler/package.json": JSON.stringify({
				version: "4.163.0",
			}),
		});

		expect(resolveInstalledPackage(workspacePaths(), "wrangler")).toEqual({
			directory: resolve("node_modules/wrangler"),
			packageJson: { version: "4.163.0" },
		});
	});

	it.for(["apps/worker", "apps"])(
		"prefers an installation in %s over the workspace root",
		async (directory, { expect }) => {
			await seed({
				"node_modules/wrangler/package.json": JSON.stringify({
					version: "4.170.0",
				}),
				[`${directory}/node_modules/wrangler/package.json`]: JSON.stringify({
					version: "4.163.0",
				}),
			});

			expect(resolveInstalledPackage(workspacePaths(), "wrangler")).toEqual({
				directory: resolve(directory, "node_modules/wrangler"),
				packageJson: { version: "4.163.0" },
			});
		}
	);

	it("does not search ancestors outside the supplied paths", async ({
		expect,
	}) => {
		await seed({
			"node_modules/wrangler/package.json": JSON.stringify({
				version: "4.163.0",
			}),
		});

		expect(
			resolveInstalledPackage([resolve("apps/worker/node_modules")], "wrangler")
		).toBeUndefined();
		expect(resolveInstalledPackage([], "wrangler")).toBeUndefined();
	});

	it("returns undefined when no listed directory contains the package", ({
		expect,
	}) => {
		expect(
			resolveInstalledPackage(workspacePaths(), "wrangler")
		).toBeUndefined();
	});

	it.for(["{ invalid JSON", ""])(
		"does not fall back past a malformed nearer manifest: %j",
		async (manifest, { expect }) => {
			await seed({
				"node_modules/wrangler/package.json": JSON.stringify({
					version: "4.170.0",
				}),
				"apps/worker/node_modules/wrangler/package.json": manifest,
			});

			expect(
				resolveInstalledPackage(workspacePaths(), "wrangler")
			).toBeUndefined();
		}
	);

	it("resolves a symlinked package in a pnpm layout", async ({ expect }) => {
		const packageJson = { name: "wrangler", version: "4.163.0" };
		const target = "node_modules/.pnpm/wrangler@4.163.0/node_modules/wrangler";
		await seed({
			[`${target}/package.json`]: JSON.stringify(packageJson),
			"apps/worker/node_modules/.keep": "",
		});
		const directory = resolve("apps/worker/node_modules/wrangler");
		await symlink(resolve(target), directory, "junction");

		expect(resolveInstalledPackage(workspacePaths(), "wrangler")).toEqual({
			directory,
			packageJson,
		});
	});
});
