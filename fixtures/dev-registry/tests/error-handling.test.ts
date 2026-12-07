import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, vi } from "vitest";
import { it, runWranglerDev, waitForTimeout } from "./helpers";

describe("Dev Registry: error handling", () => {
	it("returns an error when fetching a non-existent DO class on a running worker", async ({
		devRegistryPath,
		expect,
	}) => {
		await runWranglerDev(
			"wrangler.internal-durable-object.jsonc",
			devRegistryPath
		);
		const nonexistentDO = await runWranglerDev(
			"wrangler.nonexistent-durable-object.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "durable-object",
				"test-method": "fetch",
			});
			const response = await fetch(`${nonexistentDO}?${searchParams}`);
			const body = await response.text();

			expect(response.status).toBe(500);
			expect(body).toContain(
				`Worker does not export a Durable Object class named "NonExistentObject"`
			);
		}, waitForTimeout);
	});

	it("returns an error when calling RPC on a non-existent DO class on a running worker", async ({
		devRegistryPath,
		expect,
	}) => {
		await runWranglerDev(
			"wrangler.internal-durable-object.jsonc",
			devRegistryPath
		);
		const nonexistentDO = await runWranglerDev(
			"wrangler.nonexistent-durable-object.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "durable-object",
				"test-method": "rpc",
			});
			const response = await fetch(`${nonexistentDO}?${searchParams}`);

			expect(response.status).toBe(500);
			expect(await response.text()).toContain(
				`Worker does not export a Durable Object class named "NonExistentObject"`
			);
		}, waitForTimeout);
	});

	it("returns an error when fetching a non-existent entrypoint on a running worker", async ({
		devRegistryPath,
		expect,
	}) => {
		await runWranglerDev("wrangler.worker-entrypoint.jsonc", devRegistryPath);
		const nonexistentEntrypoint = await runWranglerDev(
			"wrangler.nonexistent-entrypoint.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint",
				"test-method": "fetch",
			});
			const response = await fetch(`${nonexistentEntrypoint}?${searchParams}`);
			const body = await response.text();

			expect(response.status).toBe(500);
			expect(body).toContain(
				`Worker does not export an entrypoint named "NonExistentEntrypoint"`
			);
		}, waitForTimeout);
	});

	it("returns an error when calling RPC on a non-existent entrypoint on a running worker", async ({
		devRegistryPath,
		expect,
	}) => {
		await runWranglerDev("wrangler.worker-entrypoint.jsonc", devRegistryPath);
		const nonexistentEntrypoint = await runWranglerDev(
			"wrangler.nonexistent-entrypoint.jsonc",
			devRegistryPath
		);

		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "named-entrypoint",
				"test-method": "rpc",
			});
			const response = await fetch(`${nonexistentEntrypoint}?${searchParams}`);

			expect(response.status).toBe(500);
			expect(await response.text()).toContain(
				`Worker does not export an entrypoint named "NonExistentEntrypoint"`
			);
		}, waitForTimeout);
	});

	it("gracefully handles a stale registry entry from a prior wrangler version", async ({
		devRegistryPath,
		expect,
	}) => {
		// Start a worker that has a service binding to "service-worker"
		const exportedHandler = await runWranglerDev(
			"wrangler.exported-handler.jsonc",
			devRegistryPath
		);

		// Write an old-format registry entry (pre-native-registry) under the
		// "service-worker" name. The old format used protocol/host/port/
		// entrypointAddresses instead of debugPortAddress/defaultEntrypointService.
		await fs.mkdir(devRegistryPath, { recursive: true });
		await fs.writeFile(
			path.join(devRegistryPath, "service-worker"),
			JSON.stringify({
				protocol: "http",
				host: "127.0.0.1",
				port: 8787,
				entrypointAddresses: {
					default: { host: "127.0.0.1", port: 8787 },
				},
				durableObjects: [],
			})
		);

		// The old-format entry has no debugPortAddress, so the proxy should
		// return a 503 with the incompatible version message rather than crashing.
		// We wait specifically for the incompatible message (not the generic "not
		// found" message) to ensure the file watcher has picked up the entry.
		await vi.waitFor(async () => {
			const searchParams = new URLSearchParams({
				"test-service": "service-worker",
				"test-method": "fetch",
			});
			const response = await fetch(`${exportedHandler}?${searchParams}`);

			expect(response.status).toBe(503);
			expect(await response.text()).toEqual(
				`Worker "service-worker" is not compatible with this version of the dev server. Please update all Worker instances to the same version.`
			);
		}, waitForTimeout);
	});
});
