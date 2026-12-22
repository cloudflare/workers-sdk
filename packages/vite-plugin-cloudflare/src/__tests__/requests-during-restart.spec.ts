import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { Miniflare } from "miniflare";
import { createServer } from "vite";
import { describe, test, vi } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"requests-during-restart"
);

describe("requests during a dev server restart", () => {
	// Reference: https://github.com/cloudflare/workers-sdk/issues/17821
	test("a request received while a restart replaces the runtime gets the Worker's response", async ({
		expect,
		onTestFinished,
	}) => {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		onTestFinished(() => {
			removeDirSync(root);
		});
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
			].join("\n")
		);
		fs.writeFileSync(
			path.join(root, "src/index.ts"),
			"export default { fetch: () => new Response('ok') };"
		);

		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		onTestFinished(async () => {
			await server.close();
		});
		await server.listen(0);
		const httpServer = server.httpServer;
		assert(httpServer, "Expected the HTTP server to be defined");
		const url = server.resolvedUrls?.local[0];
		assert(url, "Expected the server URL to be defined");
		expect(await (await fetch(url)).text()).toBe("ok");

		// While the restart replaces the runtime that the old and new servers share,
		// send a request to the old server, which still answers requests. Let the
		// replacement finish only once the old server has received the request.
		const originalSetOptions = Miniflare.prototype.setOptions;
		let duringRestart: Promise<Response> | undefined;
		vi.spyOn(Miniflare.prototype, "setOptions").mockImplementation(
			async function (this: Miniflare, ...args) {
				const replaced = originalSetOptions.apply(this, args);
				if (!duringRestart) {
					const received = new Promise<void>((resolve) => {
						httpServer.once("request", () => resolve());
					});
					duringRestart = fetch(url);
					await received;
				}
				return replaced;
			}
		);
		onTestFinished(() => {
			vi.restoreAllMocks();
		});

		await server.restart();

		assert(duringRestart, "Expected a request to be sent during the restart");
		const response = await duringRestart;
		expect({
			status: response.status,
			body: await response.text(),
		}).toEqual({ status: 200, body: "ok" });
	});
});
