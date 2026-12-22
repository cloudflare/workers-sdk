import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { afterEach, describe, test } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"failed-restart-inline-plugins"
);

const WORKING_ENTRY = "export default { fetch: () => new Response('ok') };\n";
const BROKEN_ENTRY = "throw new Error('broken worker');\n" + WORKING_ENTRY;

describe("failed dev server restart with inline plugins", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	// Vite reuses inline plugin instances, so the replacement server resolves its config into the same plugin as the server that Vite keeps.
	test("serves the kept server's Worker after a failed restart that renamed it", async ({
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
		let workerName = "worker";

		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			// Without a watcher, only the explicit restart below reads the changed entry.
			server: { watch: null },
			plugins: [
				cloudflare({
					config: (loadedConfig) => ({
						...loadedConfig,
						worker: { ...loadedConfig.worker, name: workerName },
					}),
					inspectorPort: false,
					persistState: false,
				}),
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

			expect(await get()).toMatchObject({ status: 200, body: "ok" });

			// The replacement server resolves the renamed Worker, and fails because the Worker throws.
			workerName = "renamed";
			fs.writeFileSync(entry, BROKEN_ENTRY);
			await server.restart();

			// The kept server still routes requests to the Worker it was configured with.
			await expect
				.poll(get, { timeout: 10_000, interval: 250 })
				.toMatchObject({ status: 200, body: "ok" });
		} finally {
			await server.close();
		}
	});
});
