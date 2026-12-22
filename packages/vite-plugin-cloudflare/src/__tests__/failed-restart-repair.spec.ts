import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { afterEach, describe, test } from "vitest";
import type * as vite from "vite";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"failed-restart-repair"
);

const WORKING_ENTRY = "export default { fetch: () => new Response('ok') };\n";
const BROKEN_ENTRY = "throw new Error('broken worker');\n" + WORKING_ENTRY;

/**
 * From Vite 8.4, a dev server whose creation fails is closed before Vite keeps the old server.
 * Older versions leave the failed server running, and its file watcher keeps the Worker's module runner updated by accident.
 * This plugin closes the watcher of every replacement server, as Vite 8.4 does, so that the test gives the same result on any Vite version.
 */
function closeReplacementServerWatcher(): vite.Plugin {
	let serverCount = 0;

	return {
		name: "test:close-replacement-server-watcher",
		configureServer(server) {
			if (++serverCount > 1) {
				void server.watcher.close();
			}
		},
	};
}

describe("failed dev server restart", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	test("serves a repaired Worker after a restart failed because the Worker threw", async ({
		expect,
	}) => {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				"    assets: { runWorkerFirst: true },",
				"  },",
				"});",
				"",
			].join("\n")
		);
		const entry = path.join(root, "src/index.ts");
		fs.writeFileSync(entry, WORKING_ENTRY);

		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [
				closeReplacementServerWatcher(),
				cloudflare({ inspectorPort: false, persistState: false }),
			],
		});

		try {
			await server.listen(0);
			const url = server.resolvedUrls?.local[0];
			assert(url, "Expected the server URL to be defined");
			const get = async () => {
				const response = await fetch(url);
				return { status: response.status, body: await response.text() };
			};

			await expect.poll(get).toMatchObject({ status: 200, body: "ok" });

			fs.writeFileSync(entry, BROKEN_ENTRY);
			await expect.poll(async () => (await get()).status).toBe(500);

			// The restart fails because the Worker throws when the new server loads it.
			// Vite logs the failure and keeps the old server.
			await server.restart();
			expect((await get()).status).toBe(500);

			fs.writeFileSync(entry, WORKING_ENTRY);
			await expect
				.poll(get, { timeout: 10_000, interval: 250 })
				.toMatchObject({ status: 200, body: "ok" });
		} finally {
			await server.close();
		}
	});
});
