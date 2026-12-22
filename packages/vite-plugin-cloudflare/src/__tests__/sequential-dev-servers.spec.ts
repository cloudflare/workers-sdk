import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { Miniflare } from "miniflare";
import { createServer } from "vite";
import { afterEach, describe, test, vi } from "vitest";
import { GET_EXPORT_TYPES_PATH } from "../shared";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"sequential-dev-servers"
);

describe("sequential dev servers", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	// Each server gets its own root, otherwise under Vitest the second server loads the first server's cached `cloudflare.config.ts`.
	function createWorker(options: { config: string[]; entry: string[] }) {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { bindings, defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				...options.config,
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(path.join(root, "src/index.ts"), options.entry.join("\n"));

		return root;
	}

	async function fetchFromNewServer(root: string, pathname = "/") {
		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});

		try {
			await server.listen(0);
			const url = server.resolvedUrls?.local[0];
			assert(url, "Expected the server URL to be defined");

			return await (await fetch(new URL(pathname, url))).text();
		} finally {
			await server.close();
		}
	}

	test("starts Miniflare once when the Worker exports a helper function", async ({
		expect,
		onTestFinished,
	}) => {
		const setOptions = vi.spyOn(Miniflare.prototype, "setOptions");
		onTestFinished(() => setOptions.mockRestore());

		const root = createWorker({
			config: [],
			entry: [
				"export function helper() {}",
				"export default { fetch: () => new Response('hello') };",
			],
		});
		expect(await fetchFromNewServer(root)).toBe("hello");
		expect(setOptions).not.toHaveBeenCalled();
	});

	test.for([
		{
			description: "a plain class with no base class",
			config: [],
			entry: ["export class Legacy {}"],
		},
		{
			description: "a function with a prototype method",
			config: [],
			entry: [
				"export function Legacy() {}",
				"Legacy.prototype.fetch = () => new Response('ok');",
			],
		},
		{
			description: "a function declared in the config",
			config: [
				"    exports: { Legacy: { type: 'durable-object', storage: 'sqlite' } },",
			],
			entry: ["export function Legacy() {}"],
		},
	])(
		"detects $description as a Durable Object",
		async ({ config, entry }, { expect }) => {
			const root = createWorker({ config, entry });
			const exportTypes = await fetchFromNewServer(root, GET_EXPORT_TYPES_PATH);
			expect(JSON.parse(exportTypes)).toEqual({ Legacy: "DurableObject" });
		}
	);

	test("rejects a declared Durable Object that extends another entrypoint class", async ({
		expect,
	}) => {
		const root = createWorker({
			config: [
				"    exports: { Room: { type: 'durable-object', storage: 'sqlite' } },",
				"    env: { ROOM: bindings.durableObject({ worker: 'worker', exportName: 'Room' }) },",
			],
			entry: [
				"import { WorkerEntrypoint } from 'cloudflare:workers';",
				"export class Room extends WorkerEntrypoint { fetch() { return new Response('ok'); } }",
				"export default { fetch: (request, env) => env.ROOM.getByName('a').fetch(request).catch((error) => new Response(error.message)) };",
			],
		});
		expect(await fetchFromNewServer(root)).toBe(
			'Expected "Room" export of "./src/index.ts" to be a subclass of `DurableObject`.'
		);
	});

	test("rejects a declared Workflow that extends another entrypoint class", async ({
		expect,
	}) => {
		const root = createWorker({
			config: [
				"    exports: { Flow: { type: 'workflow', name: 'flow' } },",
				"    env: { FLOW: bindings.workflow({ name: 'flow', worker: 'worker', exportName: 'Flow' }) },",
			],
			entry: [
				"import { DurableObject } from 'cloudflare:workers';",
				"export class Flow extends DurableObject { run() {} }",
				"export default {",
				"  async fetch(request, env) {",
				"    const instance = await env.FLOW.create();",
				"    let status = await instance.status();",
				"    while (status.status !== 'complete' && status.status !== 'errored') {",
				"      await scheduler.wait(50);",
				"      status = await instance.status();",
				"    }",
				"    return new Response(status.error?.message);",
				"  },",
				"};",
			],
		});
		expect(await fetchFromNewServer(root)).toBe(
			'Expected "Flow" export of "./src/index.ts" to be a subclass of `WorkflowEntrypoint`.'
		);
	});

	// Reference: https://github.com/cloudflare/workers-sdk/issues/16324
	test("a server created after another one has closed uses its own Worker exports", async ({
		expect,
	}) => {
		const firstRoot = createWorker({
			config: [],
			entry: [
				"export default { fetch: () => new Response('ok') };",
				"export const named = { fetch: () => new Response('named') };",
			],
		});
		expect(await fetchFromNewServer(firstRoot)).toBe("ok");

		const secondRoot = createWorker({
			config: [
				"    exports: { Counter: { type: 'durable-object', storage: 'sqlite' } },",
				"    env: { COUNTER: bindings.durableObject({ worker: 'worker', exportName: 'Counter' }) },",
			],
			entry: [
				"import { DurableObject } from 'cloudflare:workers';",
				"export class Counter extends DurableObject {}",
				"export default { fetch: (_request, env) => new Response(env.COUNTER ? 'ok' : 'no binding') };",
			],
		});
		expect(await fetchFromNewServer(secondRoot)).toBe("ok");
	});
});
