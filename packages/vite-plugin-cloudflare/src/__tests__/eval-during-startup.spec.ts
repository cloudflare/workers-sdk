import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { describe, test } from "vitest";

// https://github.com/cloudflare/workers-sdk/issues/17310
describe("code generation from strings during Worker startup", () => {
	runInTempDir();

	async function startDevServer(
		entry: string,
		onTestFinished: (fn: () => Promise<void>) => void
	) {
		// From 2025-06-01, `allow_eval_during_startup` is on by default, so
		// workerd (and production) allow `eval()` and `new Function()` at module
		// scope, but not while handling a request.
		await fs.writeFile(
			"cloudflare.config.ts",
			`export default {
				worker: {
					name: "eval-during-startup",
					entrypoint: "./index.js",
					compatibilityDate: "2026-04-01",
				},
			};`
		);
		await fs.writeFile("index.js", entry);
		const server = await createServer({
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			server: { watch: null },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
					types: { generate: false },
				}),
			],
		});
		onTestFinished(() => server.close());
		await server.listen(0);
		const url = server.resolvedUrls?.local[0];
		assert(url);
		return url;
	}

	test("allows `new Function()` at module scope of the Worker entry", async ({
		expect,
		onTestFinished,
	}) => {
		const url = await startDevServer(
			`
			const handler = Function("request", "return new Response('created at startup')");
			export default { fetch: handler };
			`,
			onTestFinished
		);
		const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		expect(await response.text()).toBe("created at startup");
		expect(response.status).toBe(200);
	});

	test("allows `eval()` at module scope of the Worker entry", async ({
		expect,
		onTestFinished,
	}) => {
		const url = await startDevServer(
			`
			const value = (0, eval)("'evaluated at ' + 'startup'");
			export default { fetch() { return new Response(value); } };
			`,
			onTestFinished
		);
		const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		expect(await response.text()).toBe("evaluated at startup");
		expect(response.status).toBe(200);
	});

	test("still disallows `new Function()` while handling a request", async ({
		expect,
		onTestFinished,
	}) => {
		const url = await startDevServer(
			`
			export default {
				fetch() {
					try {
						Function("return 1")();
						return new Response("allowed");
					} catch (error) {
						return new Response(error.name);
					}
				},
			};
			`,
			onTestFinished
		);
		const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		expect(await response.text()).toBe("EvalError");
	});
});
