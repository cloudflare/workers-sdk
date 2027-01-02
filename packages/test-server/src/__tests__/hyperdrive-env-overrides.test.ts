import path from "node:path";
import {
	getWorkerBundleDir,
	writeRootConfig,
	writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { bindings } from "@cloudflare/config";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, onTestFinished, vi } from "vitest";
import { createTestServer } from "../index";

// Starting a real session needs Cloudflare credentials
vi.mock("@cloudflare/remote-bindings", () => ({
	maybeStartOrUpdateRemoteProxySession: vi.fn(),
}));

describe("createTestServer Hyperdrive envOverrides", () => {
	runInTempDir();
	beforeEach(() => {
		vi.mocked(maybeStartOrUpdateRemoteProxySession).mockResolvedValue(null);
	});

	it("prefers a Hyperdrive override's connection string over the local env", async ({
		expect,
	}) => {
		// The process environment takes precedence over `.env`, so it mustn't set one
		vi.stubEnv(
			"CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
			undefined
		);
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await writeRootConfig({
			root: "app",
			buildContext: { isPreview: false, mode: "production" },
		});
		await writeWorkerConfig({
			root: "app",
			directoryName: "default",
			config: {
				compatibilityDate: "2026-10-01",
				name: "app",
				env: {
					HYPERDRIVE: bindings.hyperdrive({
						id: "configured",
						dev: {
							connectionString:
								"postgres://postgres:postgres@127.0.0.1:15432/configured",
						},
					}),
				},
			},
			manifest: { type: "partial", mainModule: "index.js", modules: {} },
		});
		await seed({
			[path.join(getWorkerBundleDir("app", "default"), "index.js")]:
				`export default {
				fetch(request, env) {
					return new Response(env.HYPERDRIVE.database);
				},
			};`,
			// As a project's `.env`, which sets its local database for `cf dev`
			"app/.env":
				"CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgres://postgres:postgres@127.0.0.1:15432/from_env",
		});
		const server = createTestServer({
			workers: [
				{
					projectDir: "app",
					envOverrides: {
						HYPERDRIVE: bindings.hyperdrive({
							id: "test",
							dev: {
								connectionString:
									"postgres://postgres:postgres@127.0.0.1:15432/from_test",
							},
						}),
					},
				},
			],
		});
		onTestFinished(server.close);

		await server.listen();
		expect(await (await server.fetch("/")).text()).toBe("from_test");
	});
});
