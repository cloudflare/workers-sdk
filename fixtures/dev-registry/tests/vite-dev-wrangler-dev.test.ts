import * as path from "node:path";
import { describe, vi, onTestFinished } from "vitest";
import {
	it,
	runViteDev,
	runWranglerDev,
	startTailPair,
	waitForTimeout,
} from "./helpers";

describe("Dev Registry: vite dev <-> wrangler dev", () => {
	it("shares the canonical registry override despite conflicting legacy paths", async ({
		devRegistryPath,
		expect,
	}) => {
		vi.stubEnv(
			"WRANGLER_REGISTRY_PATH",
			path.join(devRegistryPath, "wrangler")
		);
		vi.stubEnv(
			"MINIFLARE_REGISTRY_PATH",
			path.join(devRegistryPath, "miniflare")
		);
		onTestFinished(() => vi.unstubAllEnvs());
		const workerEntrypoint = await runViteDev(
			"vite.worker-entrypoint.config.ts",
			devRegistryPath
		);
		const exportedHandler = await runWranglerDev(
			"wrangler.exported-handler.jsonc",
			devRegistryPath
		);

		// Test wrangler dev -> vite dev yet
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);
			expect(await response.text()).toBe("Hello from Worker Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		// Test vite dev -> wrangler dev
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "exported-handler",
				"test-method": "fetch",
			});
			const response = await fetch(`${workerEntrypoint}?${searchParams}`);
			expect(await response.text()).toBe("Hello from exported handler!");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports exported handler fetch over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const workerEntrypoint = await runViteDev(
			"vite.worker-entrypoint.config.ts",
			devRegistryPath
		);

		// Test fallback service before exported-handler is started
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "exported-handler",
				"test-method": "fetch",
			});
			const response = await fetch(`${workerEntrypoint}?${searchParams}`);

			expect(await response.text()).toEqual(
				`Worker "exported-handler" not found. Make sure it is running locally.`
			);
			expect(response.status).toBe(503);
		}, waitForTimeout);

		const exportedHandler = await runWranglerDev(
			"wrangler.exported-handler.jsonc",
			devRegistryPath
		);

		// Test wrangler dev -> vite dev yet
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);
			expect(await response.text()).toBe("Hello from Worker Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		// Test vite dev -> wrangler dev
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "exported-handler",
				"test-method": "fetch",
			});
			const response = await fetch(`${workerEntrypoint}?${searchParams}`);
			expect(await response.text()).toBe("Hello from exported handler!");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports service worker fetch over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const viteDevURL = await runViteDev(
			"vite.exported-handler.config.ts",
			devRegistryPath
		);

		// Test fallback before exported-handler is started
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "service-worker",
				"test-method": "fetch",
			});
			const response = await fetch(`${viteDevURL}?${searchParams}`);

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "service-worker" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await runWranglerDev(
			["wrangler.service-worker.jsonc", "wrangler.worker-entrypoint.jsonc"],
			devRegistryPath
		);

		// Test vite dev -> wrangler dev
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "service-worker",
				"test-method": "fetch",
			});
			const response = await fetch(`${viteDevURL}?${searchParams}`);
			expect(await response.text()).toEqual("Hello from service worker!");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports RPC over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const workerEntrypoint = await runViteDev(
			"vite.worker-entrypoint.config.ts",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint-with-assets",
				"test-method": "rpc",
			});
			const response = await fetch(`${workerEntrypoint}?${searchParams}`);
			expect(response.status).toBe(500);
			expect(await response.text()).toEqual(
				`Worker "worker-entrypoint-with-assets" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		const workerEntrypointWithAssets = await runWranglerDev(
			"wrangler.worker-entrypoint-with-assets.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint",
				"test-method": "rpc",
			});
			const response = await fetch(
				`${workerEntrypointWithAssets}?${searchParams}`
			);
			expect(await response.text()).toEqual("Pong");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint-with-assets",
				"test-method": "rpc",
			});
			const response = await fetch(`${workerEntrypoint}?${searchParams}`);
			expect(await response.text()).toEqual("Pong");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports tail handler from wrangler dev to vite dev", async ({
		devRegistryPath,
		expect,
	}) => {
		const [exportedHandlerWithAssets, workerEntrypoint] = await startTailPair(
			() =>
				runViteDev(
					"vite.exported-handler-with-assets.config.ts",
					devRegistryPath
				),
			() => runWranglerDev("wrangler.worker-entrypoint.jsonc", devRegistryPath)
		);

		const searchParams = new URLSearchParams({
			"test-method": "tail",
		});

		await vi.waitFor(async () => {
			// Trigger tail handler of exported-handler-with-assets via worker-entrypoint
			await fetch(`${workerEntrypoint}?${searchParams}`, {
				method: "POST",
				body: JSON.stringify(["hello from test"]),
			});
			await fetch(`${workerEntrypoint}?${searchParams}`, {
				method: "POST",
				body: JSON.stringify(["yet another log", "and another one"]),
			});

			const response = await fetch(
				`${exportedHandlerWithAssets}?${searchParams}`
			);

			expect(await response.json()).toEqual({
				worker: "exported-handler",
				tailEvents: expect.arrayContaining([
					[["[Worker Entrypoint]"], ["hello from test"]],
					[["[Worker Entrypoint]"], ["yet another log", "and another one"]],
				]),
			});
		}, waitForTimeout);
	});

	it("supports tail handler from vite dev to wrangler dev", async ({
		devRegistryPath,
		expect,
	}) => {
		const [exportedHandler, exportedHandlerWithAssets] = await startTailPair(
			() => runWranglerDev("wrangler.exported-handler.jsonc", devRegistryPath),
			() =>
				runViteDev(
					"vite.exported-handler-with-assets.config.ts",
					devRegistryPath
				)
		);

		const searchParams = new URLSearchParams({
			"test-method": "tail",
		});

		await vi.waitFor(async () => {
			// Trigger tail handler of exported-handler via exported-handler-with-assets
			await fetch(`${exportedHandlerWithAssets}?${searchParams}`, {
				method: "POST",
				body: JSON.stringify(["hello world", "this is the 2nd log"]),
			});
			await fetch(`${exportedHandlerWithAssets}?${searchParams}`, {
				method: "POST",
				body: JSON.stringify(["some other log"]),
			});

			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(await response.json()).toEqual({
				worker: "exported-handler",
				tailEvents: expect.arrayContaining([
					[["[exported-handler]"], ["hello world", "this is the 2nd log"]],
					[["[exported-handler]"], ["some other log"]],
				]),
			});
		}, waitForTimeout);
	});

	it("supports queues across dev sessions", async ({
		devRegistryPath,
		expect,
	}) => {
		const exportedHandler = await runViteDev(
			"vite.exported-handler.config.ts",
			devRegistryPath
		);
		const workerEntrypoint = await runWranglerDev(
			"wrangler.worker-entrypoint.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const sendParams = new URLSearchParams({
				"test-method": "queue-send",
			});
			const sendResponse = await fetch(`${exportedHandler}?${sendParams}`, {
				method: "POST",
				body: "hello from vite to wrangler",
			});
			expect(await sendResponse.text()).toBe("Queued");
			expect(sendResponse.status).toBe(200);

			const receivedParams = new URLSearchParams({
				"test-method": "queue-received",
			});
			const receivedResponse = await fetch(
				`${workerEntrypoint}?${receivedParams}`
			);
			expect(await receivedResponse.json()).toContain(
				"hello from vite to wrangler"
			);
		}, waitForTimeout);
	});
});
