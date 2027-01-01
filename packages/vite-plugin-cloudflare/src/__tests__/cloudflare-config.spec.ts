import assert from "node:assert";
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

describe("cloudflare.config.ts", () => {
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

	test("loads a custom relative configPath and generates types for it", async ({
		expect,
	}) => {
		fs.mkdirSync(path.join(root, "configs"), { recursive: true });
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/index.ts"), "export default {};");
		const customConfigPath = path.join(root, "configs/worker-a.config.ts");
		fs.writeFileSync(
			customConfigPath,
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker-a',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				"  },",
				"});",
			].join("\n")
		);

		const result = await resolvePluginConfig(
			{ configPath: "./configs/worker-a.config.ts" },
			{ root },
			viteEnv
		);

		assert(result.type === "workers");
		expect(result.configPaths).toContain(customConfigPath);
		expect(result.environmentNameToWorkerMap.get("ssr")?.config).toMatchObject({
			name: "worker-a",
			entrypoint: "./src/index.ts",
		});
		const content = fs.readFileSync(typesPath(), "utf8");
		expect(content).toContain(
			'import("../../configs/worker-a.config").default'
		);
	});

	test("loads a custom absolute configPath outside root", async ({
		expect,
	}) => {
		const outsideDir = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "outside-"))
		);
		try {
			fs.mkdirSync(path.join(root, "src"), { recursive: true });
			fs.writeFileSync(path.join(root, "src/index.ts"), "export default {};");
			const customConfigPath = path.join(outsideDir, "custom.config.ts");
			fs.writeFileSync(
				customConfigPath,
				[
					"import { defineConfig } from '@cloudflare/config';",
					"export default defineConfig({",
					"  worker: {",
					"    name: 'outside-worker',",
					"    entrypoint: './src/index.ts',",
					"    compatibilityDate: '2024-12-30',",
					"  },",
					"});",
				].join("\n")
			);

			const result = await resolvePluginConfig(
				{ configPath: customConfigPath, types: { generate: false } },
				{ root },
				viteEnv
			);

			assert(result.type === "workers");
			expect(result.configPaths).toContain(customConfigPath);
			expect(result.environmentNameToWorkerMap.get("ssr")?.config.name).toBe(
				"outside-worker"
			);
		} finally {
			removeDirSync(outsideDir);
		}
	});

	test("throws when an explicit configPath does not exist even if default or Wrangler config exists", async ({
		expect,
	}) => {
		seedWorker();
		fs.writeFileSync(path.join(root, "wrangler.jsonc"), "{}");

		await expect(
			resolvePluginConfig(
				{ configPath: "./missing.config.ts" },
				{ root },
				viteEnv
			)
		).rejects.toThrow(
			`Could not find Cloudflare configuration file at \`${path.join(root, "missing.config.ts")}\`.`
		);
	});

	test("throws when an explicit configPath points to a directory or empty string", async ({
		expect,
	}) => {
		fs.mkdirSync(path.join(root, "configs"), { recursive: true });

		await expect(
			resolvePluginConfig({ configPath: "./configs" }, { root }, viteEnv)
		).rejects.toThrow(
			`Could not find Cloudflare configuration file at \`${path.join(root, "configs")}\`.`
		);
		await expect(
			resolvePluginConfig({ configPath: "" }, { root }, viteEnv)
		).rejects.toThrow(
			`Could not find Cloudflare configuration file at \`${root}\`.`
		);
	});

	test("names the custom configPath when it does not define a Worker", async ({
		expect,
	}) => {
		fs.writeFileSync(
			path.join(root, "worker-a.config.ts"),
			"export default {};"
		);

		await expect(
			resolvePluginConfig(
				{ configPath: "worker-a.config.ts" },
				{ root },
				viteEnv
			)
		).rejects.toThrow(
			"`worker-a.config.ts` must define a Worker using the `worker` property."
		);
	});
});
