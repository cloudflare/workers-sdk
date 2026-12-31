import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { test, vi } from "vitest";

runInTempDir();

// Reference: https://github.com/cloudflare/workers-sdk/issues/17822
test("restarts while the Worker throws, and then applies changes to the Worker", async ({
	expect,
	onTestFinished,
}) => {
	const worker = (text: string) =>
		`export default { fetch: () => new Response("${text}") };`;
	await fs.writeFile("worker.ts", worker("initial"));
	await fs.writeFile(
		"cloudflare.config.ts",
		`export default { worker: {
			name: "worker",
			entrypoint: "./worker.ts",
			compatibilityDate: "2025-12-01",
		} };`
	);

	const server = await createServer({
		configFile: false,
		logLevel: "silent",
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
				types: { generate: false },
			}),
		],
	});
	onTestFinished(() => server.close());
	await server.listen(0);
	const waitForResponse = (expected: string) =>
		vi.waitFor(
			async () => {
				const url = server.resolvedUrls?.local[0];
				assert(url);
				const response = await fetch(url);
				expect(await response.text()).toContain(expected);
			},
			{ timeout: 10_000, interval: 100 }
		);
	await waitForResponse("initial");

	await fs.writeFile("worker.ts", `throw new Error("broken Worker");`);
	await waitForResponse("broken Worker");
	const { config } = server;
	await server.restart();
	// Vite keeps the previous config when a restart fails
	expect(server.config).not.toBe(config);
	await waitForResponse("broken Worker");

	await fs.writeFile(
		"worker.ts",
		`import { WorkerEntrypoint } from "cloudflare:workers";
		export class Added extends WorkerEntrypoint {
			greet() { return "repaired"; }
		}
		export default {
			fetch: async (request, env, ctx) => new Response(await ctx.exports.Added.greet()),
		};`
	);
	await waitForResponse("repaired");
});
