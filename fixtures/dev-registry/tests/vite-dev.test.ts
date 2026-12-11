import { describe, vi } from "vitest";
import { it, runViteDev, startTailPair, waitForTimeout } from "./helpers";

describe("Dev Registry: vite dev <-> vite dev", () => {
	it("supports exported handler fetch over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const workerEntrypointWithAssets = await runViteDev(
			"vite.worker-entrypoint-with-assets.config.ts",
			devRegistryPath
		);
		await runViteDev("vite.worker-entrypoint.config.ts", devRegistryPath);

		// Test fallback before exported-handler is started
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "exported-handler",
				"test-method": "fetch",
			});
			const response = await fetch(
				`${workerEntrypointWithAssets}?${searchParams}`
			);

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "exported-handler" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		const exportedHandler = await runViteDev(
			"vite.exported-handler.config.ts",
			devRegistryPath
		);

		// Test exported-handler -> worker-entrypoint-with-assets
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint-with-assets",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(await response.text()).toBe("Hello from Worker Entrypoint!");
			expect(response.status).toBe(200);

			// Test fetching asset from "worker-entrypoint-with-assets" over service binding
			// Exported handler has no assets, so it will hit the user worker and
			// forward the request to "worker-entrypoint-with-assets" with the asset path
			const assetResponse = await fetch(
				`${exportedHandler}/example.txt?${searchParams}`
			);
			expect(await assetResponse.text()).toBe("This is an example asset file");
		}, waitForTimeout);

		// Test worker-entrypoint-with-assets -> exported-handler
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "exported-handler",
				"test-method": "fetch",
			});
			const response = await fetch(
				`${workerEntrypointWithAssets}?${searchParams}`
			);

			expect(await response.text()).toEqual("Hello from exported handler!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		// Test exported-handler -> named-entrypoint
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(await response.text()).toEqual("Hello from Named Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		// Test exported-handler -> named-entrypoint-with-assets
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint-with-assets",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(await response.text()).toEqual("Hello from Named Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports RPC over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const exportedHandler = await runViteDev(
			"vite.exported-handler.config.ts",
			devRegistryPath
		);
		await runViteDev("vite.worker-entrypoint.config.ts", devRegistryPath);

		// Test fallback before worker-entrypoint-with-assets is started
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint-with-assets",
				"test-method": "rpc",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(500);
			expect(await response.text()).toEqual(
				`Worker "worker-entrypoint-with-assets" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await runViteDev(
			"vite.worker-entrypoint-with-assets.config.ts",
			devRegistryPath
		);

		// Test exported-handler -> worker-entrypoint RPC
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint",
				"test-method": "rpc",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(200);
			expect(await response.text()).toEqual("Pong");
		}, waitForTimeout);

		// Test exported-handler -> worker-entrypoint-with-assets RPC
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint-with-assets",
				"test-method": "rpc",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(200);
			expect(await response.text()).toEqual("Pong");
		}, waitForTimeout);

		// Test exported-handler -> named-entrypoint RPC
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint",
				"test-method": "rpc",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(200);
			expect(await response.text()).toEqual("Pong from Named Entrypoint");
		}, waitForTimeout);

		// Test exported-handler -> named-entrypoint-with-assets RPC
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint-with-assets",
				"test-method": "rpc",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(200);
			expect(await response.text()).toEqual("Pong from Named Entrypoint");
		}, waitForTimeout);
	});

	it("supports WebSocket upgrade over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const exportedHandler = await runViteDev(
			"vite.exported-handler.config.ts",
			devRegistryPath
		);
		await runViteDev("vite.worker-entrypoint.config.ts", devRegistryPath);

		// Test exported-handler -> worker-entrypoint WebSocket proxy
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "worker-entrypoint",
				"test-method": "websocket-proxy",
			});
			const wsUrl = `${exportedHandler.replace("http", "ws")}?${searchParams}`;
			const ws = new WebSocket(wsUrl);

			const message = await new Promise<string>((resolve, reject) => {
				ws.addEventListener("open", () => ws.send("hello"));
				ws.addEventListener("message", (event) => {
					resolve(String(event.data));
					ws.close();
				});
				ws.addEventListener("error", () =>
					reject(new Error("WebSocket connection failed"))
				);
			});

			expect(message).toBe("echo:hello");
		}, waitForTimeout);
	});

	it("supports tail handler when the consumer has assets", async ({
		devRegistryPath,
		expect,
	}) => {
		const [exportedHandlerWithAssets, workerEntrypoint] = await startTailPair(
			() =>
				runViteDev(
					"vite.exported-handler-with-assets.config.ts",
					devRegistryPath
				),
			() => runViteDev("vite.worker-entrypoint.config.ts", devRegistryPath)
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

	it("supports tail handler when the producer has assets", async ({
		devRegistryPath,
		expect,
	}) => {
		const [exportedHandler, exportedHandlerWithAssets] = await startTailPair(
			() => runViteDev("vite.exported-handler.config.ts", devRegistryPath),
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
		const workerEntrypoint = await runViteDev(
			"vite.worker-entrypoint.config.ts",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const sendParams = new URLSearchParams({
				"test-method": "queue-send",
			});
			const sendResponse = await fetch(`${exportedHandler}?${sendParams}`, {
				method: "POST",
				body: "hello from vite producer",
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
				"hello from vite producer"
			);
		}, waitForTimeout);
	});
});
