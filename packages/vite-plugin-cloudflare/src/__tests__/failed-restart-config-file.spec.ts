import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { afterEach, describe, test } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"failed-restart-config-file"
);

const WORKING_ENTRY = "export default { fetch: () => new Response('ok') };\n";
const BROKEN_ENTRY = "throw new Error('broken worker');\n" + WORKING_ENTRY;

// Vite loads `vite.config.ts` again on every restart, so each server gets its own `cloudflare()` plugin.
// From Vite 8.4, a server that fails during a restart is closed. Older versions leave it running, and
// its watcher keeps the Worker's module runner updated by accident, so the config closes the watcher
// of every replacement server, as Vite 8.4 does, for the test to give the same result on any version.
const VITE_CONFIG = [
	"import { cloudflare } from '@cloudflare/vite-plugin';",
	"import { defineConfig } from 'vite';",
	"",
	"const servers = (globalThis.__failedRestartConfigFileServers ??= new Map());",
	"",
	"export default defineConfig({",
	"  plugins: [",
	"    {",
	"      name: 'test:close-replacement-server-watcher',",
	"      configureServer(server) {",
	"        const count = (servers.get(server.config.root) ?? 0) + 1;",
	"        servers.set(server.config.root, count);",
	"        if (count > 1) {",
	"          void server.watcher.close();",
	"        }",
	"      },",
	"    },",
	"    cloudflare({ inspectorPort: false, persistState: false }),",
	"  ],",
	"});",
	"",
].join("\n");

describe("failed dev server restart with a Vite config file", () => {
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
		fs.writeFileSync(path.join(root, "vite.config.ts"), VITE_CONFIG);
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

		const server = await createServer({ root, logLevel: "silent" });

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
