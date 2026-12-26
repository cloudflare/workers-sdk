import { describe, vi } from "vitest";
import {
	it,
	runViteDev,
	runWranglerDev,
	setupPlatformProxy,
	waitForTimeout,
} from "./helpers";

describe("Dev Registry: getPlatformProxy -> wrangler / vite dev", () => {
	it("supports fetch over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const { env } = await setupPlatformProxy(
			"wrangler.worker-entrypoint.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const response =
				await env.WORKER_ENTRYPOINT_WITH_ASSETS.fetch("http://localhost");

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "worker-entrypoint-with-assets" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await vi.waitFor(async () => {
			const response = await env.EXPORTED_HANDLER.fetch("http://localhost");

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "exported-handler" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await runViteDev(
			"vite.worker-entrypoint-with-assets.config.ts",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const response =
				await env.WORKER_ENTRYPOINT_WITH_ASSETS.fetch("http://localhost");

			expect(await response.text()).toEqual("Hello from Worker Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		await vi.waitFor(async () => {
			const response = await env.EXPORTED_HANDLER.fetch("http://localhost");

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "exported-handler" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await runWranglerDev("wrangler.exported-handler.jsonc", devRegistryPath);

		await vi.waitFor(async () => {
			const response = await env.EXPORTED_HANDLER.fetch("http://localhost");

			expect(await response.text()).toEqual("Hello from exported handler!");
			expect(response.status).toBe(200);
		}, waitForTimeout);

		await vi.waitFor(async () => {
			const response =
				await env.WORKER_ENTRYPOINT_WITH_ASSETS.fetch("http://localhost");

			expect(await response.text()).toEqual("Hello from Worker Entrypoint!");
			expect(response.status).toBe(200);
		}, waitForTimeout);
	});

	it("supports RPC over service binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const { env } = await setupPlatformProxy(
			"wrangler.exported-handler.jsonc",
			devRegistryPath
		);

		await expect(
			env.WORKER_ENTRYPOINT.ping()
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: Worker "worker-entrypoint" not found. Make sure it is running locally.]`
		);

		await expect(
			env.WORKER_ENTRYPOINT_WITH_ASSETS.ping()
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: Worker "worker-entrypoint-with-assets" not found. Make sure it is running locally.]`
		);

		await runViteDev("vite.worker-entrypoint.config.ts", devRegistryPath);

		await vi.waitFor(async () => {
			const result = await env.WORKER_ENTRYPOINT.ping();
			expect(result).toBe("Pong");
		}, waitForTimeout);

		await runWranglerDev(
			[
				"wrangler.worker-entrypoint-with-assets.jsonc",
				"wrangler.internal-durable-object.jsonc",
			],
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const result = await env.WORKER_ENTRYPOINT_WITH_ASSETS.ping();

			expect(result).toBe("Pong");
		}, waitForTimeout);
	});

	it("supports fetch over durable object binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const { env } = await setupPlatformProxy(
			"wrangler.external-durable-object.jsonc",
			devRegistryPath
		);
		const id = env.DURABLE_OBJECT.newUniqueId();
		const stub = env.DURABLE_OBJECT.get(id);

		await vi.waitFor(async () => {
			const response = await stub.fetch("http://localhost");
			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "internal-durable-object" not found. Make sure it is running locally.`
			);
		}, waitForTimeout);

		await runWranglerDev(
			"wrangler.internal-durable-object.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const response = await stub.fetch("http://localhost");

			expect(response.status).toBe(200);
			expect(await response.text()).toEqual("Hello from Durable Object!");
		}, waitForTimeout);
	});

	it("supports RPC over durable object binding", async ({
		devRegistryPath,
		expect,
	}) => {
		const { env } = await setupPlatformProxy(
			"wrangler.external-durable-object.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const id = env.DURABLE_OBJECT.newUniqueId();
			const stub = env.DURABLE_OBJECT.get(id);

			await expect(stub.ping()).rejects.toThrow();
		}, waitForTimeout);

		await runWranglerDev(
			"wrangler.internal-durable-object.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const id = env.DURABLE_OBJECT.newUniqueId();
			const stub = env.DURABLE_OBJECT.get(id);

			const result = await stub.ping();
			expect(result).toEqual("Pong");
		}, waitForTimeout);
	});
});
