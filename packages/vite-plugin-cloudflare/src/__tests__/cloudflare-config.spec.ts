import * as fs from "node:fs";
import * as path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { resolvePluginConfig } from "../plugin-config";
import type { WorkersResolvedConfig } from "../plugin-config";

const { FAKE_RUNTIME_TYPES, appendRuntimeTypesMock } = vi.hoisted(() => ({
	FAKE_RUNTIME_TYPES: "declare type __FakeRuntimeType = true;",
	appendRuntimeTypesMock: vi.fn(),
}));

vi.mock("@cloudflare/runtime-types", () => ({
	appendRuntimeTypes: appendRuntimeTypesMock,
}));

const viteEnv = { mode: "development", command: "serve" as const };
const viteBuildEnv = { mode: "production", command: "build" as const };
const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "cloudflare-config");

describe("Cloudflare configuration", () => {
	let root: string;
	function typesPath(): string {
		return path.join(root, ".cloudflare/types/index.d.ts");
	}

	beforeEach(() => {
		appendRuntimeTypesMock.mockReset();
		appendRuntimeTypesMock.mockImplementation(
			async (content: string) => `${content}\n${FAKE_RUNTIME_TYPES}`
		);
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		root = fs.realpathSync(fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-")));
	});

	afterEach(() => removeDirSync(root));

	function seedWorker(options?: { env?: string }) {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/index.ts"), "export default {};");
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'entry-worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				options?.env ? `  ${options.env}` : "",
				"  },",
				"});",
			].join("\n")
		);
	}

	test("is optional", async ({ expect }) => {
		const result = await resolvePluginConfig({}, { root }, viteEnv);

		expect(result.type).toBe("assets-only");
		if (result.type === "assets-only") {
			expect(result.configPaths).toEqual(new Set());
		}
	});

	test("loads cloudflare.config.json for builds and watches the file", async ({
		expect,
	}) => {
		const configPath = path.join(root, "cloudflare.config.json");
		fs.writeFileSync(
			configPath,
			JSON.stringify({
				$schema: "./config-schema.json",
				worker: {
					name: "json-worker",
					compatibilityDate: "2026-11-01",
					entrypoint: "./src/index.ts",
					env: { CACHE: { type: "kv" } },
				},
			})
		);
		const result = await resolvePluginConfig(
			{ types: { includeRuntime: false } },
			{ root },
			viteBuildEnv
		);

		expect(result).toMatchObject({
			type: "workers",
			configPaths: new Set([configPath]),
		});
		if (result.type === "workers") {
			expect(
				result.environmentNameToWorkerMap.get("ssr")?.config
			).toMatchObject({
				name: "json-worker",
				entrypoint: "./src/index.ts",
			});
		}
		expect(fs.readFileSync(typesPath(), "utf8")).toContain('"type": "kv"');
	});

	test("explains when a top-level field is placed under worker", async ({
		expect,
	}) => {
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			`export default {
				worker: {
					name: "test",
					compatibilityDate: "2026-11-23",
					accountId: "xyz",
				},
			};`
		);

		await expect(resolvePluginConfig({}, { root }, viteEnv)).rejects
			.toThrowErrorMatchingInlineSnapshot(`
			[ConfigValidationError: Invalid \`cloudflare.config.ts\`:
			✖ Unrecognized key: "accountId". "accountId" belongs at the top level of the config, outside "worker".
			  → at worker]
		`);
	});

	test("does not suggest the top level for an unknown field under worker", async ({
		expect,
	}) => {
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			`export default {
				worker: {
					name: "test",
					compatibilityDate: "2026-11-23",
					unknownSetting: true,
				},
			};`
		);

		await expect(resolvePluginConfig({}, { root }, viteEnv)).rejects
			.toThrowErrorMatchingInlineSnapshot(`
			[ConfigValidationError: Invalid \`cloudflare.config.ts\`:
			✖ Unrecognized key: "unknownSetting"
			  → at worker]
		`);
	});

	test.for([
		["auxiliary", "accountId"],
		["prerender", "accountId"],
		["auxiliary", "worker"],
		["prerender", "worker"],
	] as const)(
		"does not suggest the project root for a %s Worker with an invalid %s field",
		async ([workerType, key], { expect }) => {
			seedWorker();
			const workerConfig = {
				name: "non-entry-worker",
				compatibilityDate: "2026-11-23",
				entrypoint: "./src/index.ts",
			};
			const config =
				key === "worker"
					? { worker: workerConfig }
					: { ...workerConfig, accountId: "xyz" };
			const pluginConfig =
				workerType === "auxiliary"
					? { auxiliaryWorkers: [{ config }] }
					: { prerenderWorker: { config } };

			await expect(
				resolvePluginConfig(
					// @ts-expect-error Exercise runtime validation for a project config passed as a standalone Worker.
					pluginConfig,
					{ root },
					viteBuildEnv
				)
			).rejects.toMatchObject({
				issues: expect.arrayContaining([
					{
						code: "unrecognized_keys",
						keys: [key],
						path: [],
						message: `Unrecognized key: "${key}"`,
					},
				]),
			});
		}
	);

	test("is the default config source", async ({ expect }) => {
		seedWorker();
		const result = (await resolvePluginConfig(
			{},
			{ root },
			viteEnv
		)) as WorkersResolvedConfig;

		expect(result.type).toBe("workers");
		expect(result.types).toEqual({
			generate: true,
			includeRuntime: true,
		});
		expect(result.configPaths).toContain(
			path.join(root, "cloudflare.config.ts")
		);
		expect(result.entryWorkerEnvironmentName).toBe("ssr");
		expect(result.environmentNameToWorkerMap.get("ssr")?.config).toMatchObject({
			name: "entry-worker",
			compatibilityDate: "2024-12-30",
			entrypoint: "./src/index.ts",
		});
	});

	test("carries input Container config and export links", async ({
		expect,
	}) => {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/index.ts"), "export default {};");
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig, defineContainer, exports as workerExports } from '@cloudflare/config';",
				"const api = defineContainer({ name: 'api', image: { dockerfile: './Dockerfile' } });",
				"export default defineConfig({",
				"  containers: [api],",
				"  worker: {",
				"    name: 'entry-worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				"    exports: { ContainerDO: workerExports.durableObject({ storage: 'sqlite', container: api }) },",
				"  },",
				"});",
			].join("\n")
		);

		const result = (await resolvePluginConfig(
			{},
			{ root },
			viteEnv
		)) as WorkersResolvedConfig;

		expect(result.containers).toEqual([
			expect.objectContaining({
				name: "api",
				image: { dockerfile: "./Dockerfile" },
			}),
		]);
		expect(
			result.environmentNameToWorkerMap.get("ssr")?.config.exports
		).toMatchObject({
			ContainerDO: { container: "api" },
		});
	});

	test("generates types from the config file before applying the customizer", async ({
		expect,
	}) => {
		seedWorker({
			env: "  env: { FILE_ONLY: { type: 'text', value: 'file' } },",
		});

		const result = (await resolvePluginConfig(
			{
				config(loadedConfig) {
					return {
						...loadedConfig,
						worker: {
							...loadedConfig.worker,
							compatibilityDate: "2025-01-15",
							env: {
								...loadedConfig.worker.env,
								PLUGIN_ONLY: { type: "text", value: "plugin" },
							},
						},
					};
				},
			},
			{ root },
			viteEnv
		)) as WorkersResolvedConfig;

		const entry = result.environmentNameToWorkerMap.get("ssr");
		expect(entry?.config.env).toMatchObject({
			FILE_ONLY: { type: "text", value: "file" },
			PLUGIN_ONLY: { type: "text", value: "plugin" },
		});
		expect(entry?.config.compatibilityDate).toBe("2025-01-15");
		expect(appendRuntimeTypesMock).toHaveBeenCalledWith(
			expect.stringContaining('import("cf/config")'),
			{
				compatibilityDate: "2024-12-30",
				compatibilityFlags: [],
				existingContent: undefined,
			}
		);
		const content = fs.readFileSync(typesPath(), "utf8");
		expect(content).toContain('import("cf/config")');
		expect(content).toContain('import("../../cloudflare.config").default');
		expect(content).toContain(FAKE_RUNTIME_TYPES);
	});

	test("supports disabling generated and runtime types", async ({ expect }) => {
		seedWorker();

		await resolvePluginConfig(
			{ types: { generate: false } },
			{ root },
			viteEnv
		);
		expect(fs.existsSync(typesPath())).toBe(false);

		await resolvePluginConfig(
			{ types: { includeRuntime: false } },
			{ root },
			viteEnv
		);
		const content = fs.readFileSync(typesPath(), "utf8");
		expect(content).not.toContain(FAKE_RUNTIME_TYPES);
		expect(appendRuntimeTypesMock).not.toHaveBeenCalled();
	});

	test("generates types during build", async ({ expect }) => {
		seedWorker();
		await resolvePluginConfig({}, { root }, viteBuildEnv);
		expect(fs.existsSync(typesPath())).toBe(true);
		expect(appendRuntimeTypesMock).toHaveBeenCalledOnce();
	});
});
