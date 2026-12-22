import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { readBuildOutput } from "@cloudflare/build-output-utils";
import { getWorkerZone, removeDirSync } from "@cloudflare/workers-utils";
import { Miniflare } from "miniflare";
import { createBuilder, preview } from "vite";
import { afterEach, describe, test, vi } from "vitest";
import { cloudflare } from "../index";
import type { CloudflareConfig } from "../index";

vi.mock("@cloudflare/workers-utils", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@cloudflare/workers-utils")>();
	return { ...actual, getWorkerZone: vi.fn() };
});

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));
const sharedPreviewStorageFixturePath = path.join(
	fixturesPath,
	"shared-preview-storage"
);

describe("preview server", () => {
	afterEach(() => {
		vi.resetAllMocks();
	});

	test.for([
		{ domain: undefined, expectedHostname: undefined },
		{ domain: "example.com", expectedHostname: "example.com" },
		{
			domain: {
				hostname: "previews.example.com",
				production: false,
				previews: true,
			},
			expectedHostname: "previews.example.com",
		},
	])(
		"serves a Worker with domain %j and disposes Miniflare when closed",
		async ({ domain, expectedHostname }, { expect }) => {
			const actual = await vi.importActual<
				typeof import("@cloudflare/workers-utils")
			>("@cloudflare/workers-utils");
			vi.mocked(getWorkerZone).mockImplementation(actual.getWorkerZone);
			const disposeSpy = vi.spyOn(Miniflare.prototype, "dispose");
			const builder = await createBuilder({
				root: fixturesPath,
				logLevel: "silent",
				plugins: [
					cloudflare({
						inspectorPort: false,
						persistState: false,
						config(loadedConfig) {
							return {
								...loadedConfig,
								accountId: "customized-account",
								complianceRegion: "fedramp-high",
								containers: [
									...(loadedConfig.containers ?? []),
									{
										name: "customized-container",
										image: {
											reference: "docker.io/cloudflare/hello-world:latest",
										},
										maxInstances: 2,
									},
								],
								worker: {
									...loadedConfig.worker,
									domains: domain === undefined ? undefined : [domain],
								},
							};
						},
					}),
				],
			});

			// Build the worker
			await builder.buildApp();
			const output = await readBuildOutput(fixturesPath);
			expect(output.rootConfig).toMatchObject({
				producer: { name: "@cloudflare/vite-plugin" },
				settings: {
					accountId: "customized-account",
					complianceRegion: "fedramp-high",
				},
			});
			expect(output.containers.map(({ config }) => config)).toEqual([
				expect.objectContaining({
					name: "customized-container",
					image: { reference: "docker.io/cloudflare/hello-world:latest" },
					maxInstances: 2,
				}),
			]);
			const customizePreview = vi.fn((loadedConfig: CloudflareConfig) => ({
				...loadedConfig,
			}));

			// Start a preview server
			const previewServer = await preview({
				root: fixturesPath,
				logLevel: "silent",
				preview: { port: 0 },
				plugins: [
					cloudflare({
						inspectorPort: false,
						persistState: false,
						config: customizePreview,
					}),
				],
			});

			try {
				expect(customizePreview).not.toHaveBeenCalled();
				const url = previewServer.resolvedUrls?.local[0];
				assert(url);
				expect(await (await fetch(url)).text()).toBe("Hello World!");
				expect(getWorkerZone).toHaveReturnedWith(expectedHostname);
				expect(disposeSpy).not.toHaveBeenCalled();
			} finally {
				await previewServer.close();
			}
			expect(disposeSpy).toHaveBeenCalled();
		}
	);

	test("preview servers in the same process each use their own Miniflare instance", async ({
		expect,
	}) => {
		const builder = await createBuilder({
			root: fixturesPath,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		await builder.buildApp();

		const startPreviewServer = () =>
			preview({
				root: fixturesPath,
				logLevel: "silent",
				preview: { port: 0 },
				plugins: [cloudflare({ inspectorPort: false, persistState: false })],
			});
		const firstServer = await startPreviewServer();
		const secondServer = await startPreviewServer();
		const closeFirstServer = onceAsync(() => firstServer.close());

		try {
			const firstUrl = firstServer.resolvedUrls?.local[0];
			const secondUrl = secondServer.resolvedUrls?.local[0];
			assert(firstUrl && secondUrl, "Expected the server URLs to be defined");

			expect(await (await fetch(firstUrl)).text()).toBe("Hello World!");
			expect(await (await fetch(secondUrl)).text()).toBe("Hello World!");

			await closeFirstServer();
			expect(await (await fetch(secondUrl)).text()).toBe("Hello World!");
		} finally {
			await Promise.all([closeFirstServer(), secondServer.close()]);
		}
	});

	test("preview servers share local storage with `experimental.sharedPreviewStorage`", async ({
		expect,
		onTestFinished,
	}) => {
		const persistPath = fs.mkdtempSync(
			path.join(os.tmpdir(), "shared-preview-storage-")
		);
		onTestFinished(() => removeDirSync(persistPath));
		const pluginOptions = {
			inspectorPort: false,
			persistState: { path: persistPath },
			experimental: { sharedPreviewStorage: true },
		} as const;

		const builder = await createBuilder({
			root: sharedPreviewStorageFixturePath,
			logLevel: "silent",
			plugins: [cloudflare(pluginOptions)],
		});
		await builder.buildApp();

		const listIsolatedPaths = () =>
			fs
				.readdirSync(os.tmpdir())
				.filter((name) => name.startsWith("vite-plugin-cloudflare-"));
		const existingIsolatedPaths = new Set(listIsolatedPaths());
		const listNewIsolatedPaths = () =>
			listIsolatedPaths().filter((name) => !existingIsolatedPaths.has(name));
		const startPreviewServer = () =>
			preview({
				root: sharedPreviewStorageFixturePath,
				logLevel: "silent",
				preview: { port: 0 },
				plugins: [cloudflare(pluginOptions)],
			});
		const firstServer = await startPreviewServer();
		const secondServer = await startPreviewServer();
		const closeFirstServer = onceAsync(() => firstServer.close());

		try {
			const firstUrl = firstServer.resolvedUrls?.local[0];
			const secondUrl = secondServer.resolvedUrls?.local[0];
			assert(firstUrl && secondUrl, "Expected the server URLs to be defined");

			await fetch(firstUrl, { method: "PUT", body: "shared value" });
			expect(await (await fetch(secondUrl)).text()).toBe("shared value");
			expect(listNewIsolatedPaths()).toHaveLength(2);

			// The first server owns the storage, and Miniflare hands it over shortly after it closes
			await closeFirstServer();
			await expect
				.poll(async () => (await fetch(secondUrl)).text(), { timeout: 5_000 })
				.toBe("shared value");
		} finally {
			await Promise.all([closeFirstServer(), secondServer.close()]);
		}
		expect(listNewIsolatedPaths()).toHaveLength(0);
	});
});

function onceAsync(fn: () => Promise<void>): () => Promise<void> {
	let promise: Promise<void> | undefined;
	return () => (promise ??= fn());
}
