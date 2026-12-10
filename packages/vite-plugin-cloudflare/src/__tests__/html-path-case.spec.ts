import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

describe("HTML asset path casing", () => {
	runInTempDir();

	beforeEach(async () => {
		// Vite cannot load the Worker entry from Windows 8.3 short temp paths.
		if (process.platform === "win32") {
			const root = await fs.realpath(process.cwd());
			process.chdir(root);
			vi.stubEnv("PWD", root);
		}
	});
	afterEach(() => vi.unstubAllEnvs());

	test("matches every HTML asset path segment case-sensitively in dev", async ({
		expect,
		onTestFinished,
	}) => {
		await seed({
			"wrangler.json": JSON.stringify({
				name: "html-path-case",
				main: "worker.js",
				compatibility_date: "2025-05-01",
				assets: {
					binding: "ASSETS",
					html_handling: "auto-trailing-slash",
				},
			}),
			"worker.js": `export default {
				fetch(request, env) {
					const url = new URL(request.url);
					if (url.pathname.startsWith("/binding/")) {
						url.pathname = url.pathname.slice("/binding".length);
						return env.ASSETS.fetch(url);
					}
					return new Response("Worker fallback", { status: 404 });
				},
			};`,
			"public/News/Update.html": "<h1>News update</h1>",
			"Guides/Start.html": "<h1>Getting started</h1>",
		});

		const server = await createServer({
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
		onTestFinished(() => server.close());
		await server.listen();
		const url = server.resolvedUrls?.local[0];
		assert(url);

		for (const prefix of ["", "/binding"]) {
			for (const [pathname, heading] of [
				["/News/Update", "News update"],
				["/Guides/Start", "Getting started"],
			] as const) {
				const response = await fetch(new URL(`${prefix}${pathname}`, url));
				expect(response.status, `${prefix}${pathname}`).toBe(200);
				expect(await response.text()).toContain(`<h1>${heading}</h1>`);
			}
			for (const pathname of [
				"/news/Update",
				"/News/update",
				"/News/update.html",
				"/guides/Start",
				"/Guides/start",
				"/Guides/start.html",
			]) {
				const response = await fetch(new URL(`${prefix}${pathname}`, url), {
					redirect: "manual",
				});
				await response.text();
				expect(response.status, `${prefix}${pathname}`).toBe(404);
			}
		}
	});
});
