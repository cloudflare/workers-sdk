import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { describe, test, vi } from "vitest";
import {
	getServerWatchConfig,
	withCloudflareStateIgnored,
} from "../plugins/cloudflare-watch-ignore";

describe("withCloudflareStateIgnored", () => {
	test("ignores .cloudflare when the user has no watch.ignored", ({
		expect,
	}) => {
		expect(withCloudflareStateIgnored(undefined)).toBe("**/.cloudflare/**");
	});

	test("appends .cloudflare to existing ignore patterns", ({ expect }) => {
		expect(withCloudflareStateIgnored("**/dist/**")).toEqual([
			"**/dist/**",
			"**/.cloudflare/**",
		]);
		expect(withCloudflareStateIgnored(["**/node_modules/**"])).toEqual([
			"**/node_modules/**",
			"**/.cloudflare/**",
		]);
	});
});

describe("getServerWatchConfig", () => {
	test("does not re-enable watching when the user set server.watch to null", ({
		expect,
	}) => {
		expect(getServerWatchConfig(null)).toBeNull();
	});

	test("ignores .cloudflare when watching is enabled", ({ expect }) => {
		expect(getServerWatchConfig(undefined)).toEqual({
			ignored: "**/.cloudflare/**",
		});
		expect(
			getServerWatchConfig({ usePolling: true, ignored: "**/dist/**" })
		).toEqual({
			usePolling: true,
			ignored: ["**/dist/**", "**/.cloudflare/**"],
		});
	});
});

describe("external configPath watching", () => {
	test("restarts and reloads when an external configPath outside root changes", async ({
		expect,
		onTestFinished,
	}) => {
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "vite-config-watch-root-"))
		);
		const outsideDir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "vite-config-watch-outside-"))
		);
		onTestFinished(() => {
			removeDirSync(root);
			removeDirSync(outsideDir);
		});

		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src/index.ts"),
			`export default {
				fetch: (_request, env) => new Response(env.GENERATION),
			};`
		);

		const externalConfigPath = path.join(outsideDir, "custom.config.ts");
		const writeExternalConfig = (comment: string) => {
			fs.writeFileSync(
				externalConfigPath,
				`// ${comment}
export default {
	worker: {
		name: "external-watch-worker",
		entrypoint: "./src/index.ts",
		compatibilityDate: "2024-12-30",
	},
};`
			);
		};
		writeExternalConfig("initial");

		let generation = 0;
		const server = await createServer({
			root,
			configFile: false,
			logLevel: "silent",
			server: { port: 0 },
			plugins: [
				cloudflare({
					configPath: externalConfigPath,
					config(loadedConfig) {
						generation++;
						return {
							...loadedConfig,
							worker: {
								...loadedConfig.worker,
								env: {
									...loadedConfig.worker.env,
									GENERATION: { type: "text", value: String(generation) },
								},
							},
						};
					},
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
					types: { generate: false },
				}),
			],
		});
		try {
			await server.listen();

			const url = server.resolvedUrls?.local[0];
			assert(url, "Expected the server URL to be defined");
			expect(await (await fetch(url)).text()).toBe("1");

			await vi.waitFor(() => {
				const watched = server.watcher.getWatched();
				expect(watched[path.dirname(externalConfigPath)]).toContain(
					path.basename(externalConfigPath)
				);
			});

			const restartSpy = vi.spyOn(server, "restart");
			writeExternalConfig("updated");

			await vi.waitFor(
				async () => {
					expect(restartSpy).toHaveBeenCalled();
					expect(await (await fetch(url)).text()).toBe("2");
				},
				{ timeout: 10_000 }
			);
		} finally {
			await server.close();
		}
	});
});
