import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { createBuilder, preview } from "vite";
import { beforeEach, describe, test, vi } from "vitest";

describe("asset directory symlinks through Vite preview", () => {
	runInTempDir();
	beforeEach(async () => {
		if (process.platform === "win32") {
			const root = await fs.realpath(process.cwd());
			process.chdir(root);
			vi.stubEnv("PWD", root);
		}
		await seed({
			"wrangler.json": JSON.stringify({
				name: "assets-symlinks",
				main: "index.js",
				compatibility_date: "2026-11-27",
				assets: {
					directory: "./public",
					binding: "ASSETS",
					run_worker_first: true,
				},
			}),
			"index.js":
				"export default { fetch(request, env) { return env.ASSETS.fetch(request); } };",
			"index.html": "<html><body>Assets</body></html>",
			"public/asset.txt": "included",
			"shared/asset.txt": "shared",
		});
		const builder = await createBuilder({
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
				}),
			],
		});
		await builder.buildApp();
	});

	test("serves directory aliases and applies ignore rules to their URL paths", async ({
		expect,
		onTestFinished,
	}) => {
		await fs.writeFile(
			"dist/client/.assetsignore",
			"/ignored/\n/first/asset.txt\n"
		);
		for (const name of ["first", "second", "third", "ignored"]) {
			await fs.symlink(
				await fs.realpath("shared"),
				`dist/client/${name}`,
				"junction"
			);
		}
		const server = await preview({
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			preview: { port: 0 },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
				}),
			],
		});
		onTestFinished(() => server.close());
		const url = server.resolvedUrls?.local[0];
		assert(url);
		for (const name of ["second", "third"]) {
			const response = await fetch(new URL(`/${name}/asset.txt`, url));
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("shared");
		}
		for (const name of ["first", "ignored"]) {
			const response = await fetch(new URL(`/${name}/asset.txt`, url));
			await response.arrayBuffer();
			expect(response.status).toBe(404);
		}
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"skips traversing unreadable ignored directories",
		async ({ expect, onTestFinished }) => {
			await fs.writeFile("dist/client/.assetsignore", "/ignored/\n");
			await fs.mkdir("dist/client/ignored");
			await fs.writeFile("dist/client/ignored/asset.txt", "ignored");
			const ignoredDirectory = await fs.realpath("dist/client/ignored");
			await fs.chmod(ignoredDirectory, 0);
			try {
				await expect(fs.readdir(ignoredDirectory)).rejects.toMatchObject({
					code: "EACCES",
				});
				const server = await preview({
					root: process.cwd(),
					configFile: false,
					logLevel: "silent",
					preview: { port: 0 },
					plugins: [
						cloudflare({
							inspectorPort: false,
							persistState: false,
							remoteBindings: false,
						}),
					],
				});
				onTestFinished(() => server.close());
				const url = server.resolvedUrls?.local[0];
				assert(url);
				const included = await fetch(new URL("/asset.txt", url));
				expect(included.status).toBe(200);
				expect(await included.text()).toBe("included");
				const ignored = await fetch(new URL("/ignored/asset.txt", url));
				await ignored.arrayBuffer();
				expect(ignored.status).toBe(404);
			} finally {
				await fs.chmod(ignoredDirectory, 0o700);
			}
		}
	);

	test("skips directory aliases that point back to an ancestor", async ({
		expect,
		onTestFinished,
	}) => {
		await fs.symlink(
			await fs.realpath("dist/client"),
			"dist/client/linked",
			"junction"
		);
		const server = await preview({
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			preview: { port: 0 },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
				}),
			],
		});
		onTestFinished(() => server.close());
		const url = server.resolvedUrls?.local[0];
		assert(url);
		const included = await fetch(new URL("/asset.txt", url));
		expect(await included.text()).toBe("included");
		const ignored = await fetch(new URL("/linked/asset.txt", url));
		await ignored.arrayBuffer();
		expect(ignored.status).toBe(404);
	});
});
