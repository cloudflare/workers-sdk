import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import * as vite from "vite";
import { describe, onTestFinished, test } from "vitest";
import { cloudflare } from "../index";
import { getOutputConfig } from "../plugins/output-config";
import type { ResolvedWorkerConfig } from "../plugin-config";

describe("getWorkerOutputConfig", () => {
	function createRoot() {
		const tempRoot = fs.mkdtempSync(
			path.join(os.tmpdir(), "vite-output-config-")
		);
		onTestFinished(() => removeDirSync(tempRoot));
		return tempRoot;
	}

	test.for([
		["invalid UTF-8", Buffer.from([0xff, 0xfe])],
		["null characters", Buffer.from("ignored\0.txt")],
	] as const)(
		"rejects source .assetsignore with %s before emitting it",
		async ([, contents], { expect }) => {
			const root = createRoot();
			fs.mkdirSync(path.join(root, "public"));
			fs.writeFileSync(path.join(root, "public/index.html"), "<h1>Assets</h1>");
			fs.writeFileSync(path.join(root, "public/.assetsignore"), contents);
			fs.writeFileSync(
				path.join(root, "worker.js"),
				'export default { fetch() { return new Response("ready"); } };'
			);
			fs.writeFileSync(
				path.join(root, "wrangler.json"),
				JSON.stringify({
					name: "ignore-validation",
					main: "worker.js",
					compatibility_date: "2026-10-23",
					assets: { binding: "ASSETS" },
				})
			);
			const builder = await vite.createBuilder({
				root,
				configFile: false,
				logLevel: "silent",
				plugins: [cloudflare({ inspectorPort: false, persistState: false })],
			});

			await expect(builder.buildApp()).rejects.toThrow(
				/must be UTF-8 encoded and must not contain null characters/
			);
		}
	);

	function resolvedViteConfig(root: string): vite.ResolvedConfig {
		return {
			root,
			environments: {
				client: {
					build: { outDir: "dist/client" },
				},
			},
		} as unknown as vite.ResolvedConfig;
	}

	function workerConfig(
		root: string,
		overrides: Partial<ResolvedWorkerConfig> = {}
	): ResolvedWorkerConfig {
		return {
			name: "api-worker",
			topLevelName: "api-worker",
			main: "src/index.ts",
			compatibility_date: "2026-06-01",
			compatibility_flags: [],
			configPath: path.join(root, "workers/api/wrangler.jsonc"),
			assets: undefined,
			d1_databases: [],
			...overrides,
		} as ResolvedWorkerConfig;
	}

	test("builds the generated Worker config and rewrites D1 migration paths", ({
		expect,
	}) => {
		const root = createRoot();

		const outputConfig = getOutputConfig({
			inputWorkerConfig: workerConfig(root, {
				d1_databases: [
					{
						binding: "DATABASE",
						database_name: "db",
						database_id: "db-id",
						migrations_pattern: "migrations/*/migration.sql",
					},
				],
			}),
			workerOutputDirectory: "dist/api_worker",
			resolvedViteConfig: resolvedViteConfig(root),
			entryFileName: "index.js",
			includeAssets: false,
		});

		expect(outputConfig).toMatchObject({
			name: "api-worker",
			main: "index.js",
			no_bundle: true,
			rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
			assets: undefined,
			d1_databases: [
				{
					binding: "DATABASE",
					database_name: "db",
					database_id: "db-id",
					migrations_dir: "../../workers/api/migrations",
					migrations_pattern: "../../workers/api/migrations/*/migration.sql",
				},
			],
		});
	});

	test("uses the Vite root when the Worker config has no configPath", ({
		expect,
	}) => {
		const root = createRoot();

		const outputConfig = getOutputConfig({
			inputWorkerConfig: workerConfig(root, {
				configPath: undefined,
				d1_databases: [
					{
						binding: "DATABASE",
						database_name: "db",
						database_id: "db-id",
					},
				],
			}),
			workerOutputDirectory: "dist/api_worker",
			resolvedViteConfig: resolvedViteConfig(root),
			entryFileName: "index.js",
			includeAssets: false,
		});

		expect(outputConfig.d1_databases).toEqual([
			{
				binding: "DATABASE",
				database_name: "db",
				database_id: "db-id",
				migrations_dir: "../../migrations",
				migrations_pattern: undefined,
			},
		]);
	});

	test("rewrites named-image paths relative to the generated config", ({
		expect,
	}) => {
		const root = createRoot();

		const outputConfig = getOutputConfig({
			inputWorkerConfig: workerConfig(root, {
				containers: [
					{
						name: "managed-container",
						class_name: "ContainerDO",
						scheduling_policy: "durable_object",
						images: {
							app: {
								dockerfile: "./images/Dockerfile",
								build_context: "./context",
								build_vars: { NODE_ENV: "test" },
								jurisdictions: ["eu"],
							},
							release: { image: "docker.io/example/release:latest" },
						},
					},
				],
			}),
			workerOutputDirectory: "dist/api_worker",
			resolvedViteConfig: resolvedViteConfig(root),
			entryFileName: "index.js",
			includeAssets: false,
		});

		expect(outputConfig.containers?.[0]?.images).toEqual({
			app: {
				dockerfile: "../../workers/api/images/Dockerfile",
				build_context: "../../workers/api/context",
				build_vars: { NODE_ENV: "test" },
				jurisdictions: ["eu"],
			},
			release: { image: "docker.io/example/release:latest" },
		});
	});

	test("preserves Wrangler's default migrations directory even when it is not on disk", ({
		expect,
	}) => {
		const root = createRoot();

		const outputConfig = getOutputConfig({
			inputWorkerConfig: workerConfig(root, {
				d1_databases: [
					{
						binding: "DATABASE",
						database_name: "db",
						database_id: "db-id",
					},
				],
			}),
			workerOutputDirectory: "dist/api_worker",
			resolvedViteConfig: resolvedViteConfig(root),
			entryFileName: "index.js",
			includeAssets: false,
		});

		expect(outputConfig.d1_databases).toEqual([
			{
				binding: "DATABASE",
				database_name: "db",
				database_id: "db-id",
				migrations_dir: "../../workers/api/migrations",
				migrations_pattern: undefined,
			},
		]);
	});
});
