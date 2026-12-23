import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { resolvePluginConfig } from "../plugin-config";
import type {
	AssetsOnlyResolvedConfig,
	PluginConfig,
	CloudflareConfig,
	WorkerConfig,
	WorkersResolvedConfig,
} from "../plugin-config";

const { readBuildOutputPreviewMock } = vi.hoisted(() => ({
	readBuildOutputPreviewMock: vi.fn(),
}));

vi.mock("../build-output-preview", async (importOriginal) => ({
	...(await importOriginal<typeof import("../build-output-preview")>()),
	readBuildOutputPreview: readBuildOutputPreviewMock,
}));

const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "plugin-config");
const buildEnv = { mode: "production", command: "build" as const };

describe("resolvePluginConfig", () => {
	let root: string;

	beforeEach(() => {
		readBuildOutputPreviewMock.mockReset();
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		root = fs.realpathSync(fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-")));
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		removeDirSync(root);
	});

	function writeSource(relativePath: string) {
		const sourcePath = path.join(root, relativePath);
		fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
		fs.writeFileSync(sourcePath, "export default {};");
	}

	function writeEntryConfig(options?: {
		assetsOnly?: boolean;
		compatibilityFlags?: string[];
		entrypoint?: string;
		noEntrypoint?: boolean;
	}) {
		if (!options?.assetsOnly && !options?.noEntrypoint) {
			writeSource("src/index.ts");
		}
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'entry-worker',",
				options?.assetsOnly
					? "    assets: {},"
					: options?.noEntrypoint
						? ""
						: `    entrypoint: ${JSON.stringify(options?.entrypoint ?? "./src/index.ts")},`,
				"    compatibilityDate: '2024-12-30',",
				options?.compatibilityFlags
					? `    compatibilityFlags: ${JSON.stringify(options.compatibilityFlags)},`
					: "",
				"  },",
				"});",
			].join("\n")
		);
	}

	function createAuxiliaryWorkerConfig(
		name: string,
		overrides: Partial<WorkerConfig> = {}
	): WorkerConfig {
		return {
			name,
			entrypoint: "./src/aux.ts",
			compatibilityDate: "2024-12-30",
			...overrides,
		};
	}

	test("rejects a cloudflare.config.ts without a Worker", async ({
		expect,
	}) => {
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			"export default {};"
		);

		await expect(resolvePluginConfig({}, { root }, buildEnv)).rejects.toThrow(
			"`cloudflare.config.ts` must define a Worker using the `worker` property."
		);
	});

	test.for(["wrangler.json", "wrangler.jsonc", "wrangler.toml"])(
		"rejects %s without cloudflare.config.ts",
		async (wranglerConfigFilename, { expect }) => {
			fs.writeFileSync(path.join(root, wranglerConfigFilename), "");

			await expect(resolvePluginConfig({}, { root }, buildEnv)).rejects.toThrow(
				`Found \`${wranglerConfigFilename}\` but no \`cloudflare.config.ts\`. The Cloudflare Vite plugin no longer reads Wrangler configuration files, so this configuration would be ignored. Run \`npx cf migrate --wrangler-config ${path.join(root, wranglerConfigFilename)}\` to generate \`cloudflare.config.ts\`.`
			);
		}
	);

	test("points to the Wrangler config in a nested Vite root", async ({
		expect,
	}) => {
		const viteRoot = path.join(root, "worker app");
		fs.mkdirSync(viteRoot);
		fs.writeFileSync(path.join(root, "wrangler.jsonc"), "");
		const configPath = path.join(viteRoot, "wrangler.jsonc");
		fs.writeFileSync(configPath, "");
		const quote = process.platform === "win32" ? `"` : "'";

		await expect(
			resolvePluginConfig({}, { root: viteRoot }, buildEnv)
		).rejects.toThrow(
			`\`npx cf migrate --wrangler-config ${quote}${configPath}${quote}\``
		);
	});

	test.skipIf(process.platform === "win32").for(["worker(1)", "worker's"])(
		"passes the Wrangler config under %s as one shell argument",
		async (directory, { expect }) => {
			const viteRoot = path.join(root, directory);
			fs.mkdirSync(viteRoot);
			const configPath = path.join(viteRoot, "wrangler.jsonc");
			fs.writeFileSync(configPath, "");

			const rejection: unknown = await resolvePluginConfig(
				{},
				{ root: viteRoot },
				buildEnv
			).catch((error: unknown) => error);
			const message = rejection instanceof Error ? rejection.message : "";
			const argument =
				/`npx cf migrate --wrangler-config (.+?)` to generate/s.exec(
					message
				)?.[1];
			expect(argument).toBeDefined();
			const parsedPath = execFileSync("sh", ["-s"], {
				input: `set -- ${argument}\n[ "$#" -eq 1 ] && printf '%s' "$1"\n`,
				encoding: "utf8",
			});
			expect(parsedPath).toBe(configPath);
		}
	);

	test("loads cloudflare.config.ts when a Wrangler config also exists", async ({
		expect,
	}) => {
		writeEntryConfig();
		fs.writeFileSync(path.join(root, "wrangler.jsonc"), "");

		await expect(
			resolvePluginConfig({}, { root }, buildEnv)
		).resolves.toMatchObject({ type: "workers" });
	});

	test("sets the config context from CLOUDFLARE_PREVIEW_BUILD", async ({
		expect,
	}) => {
		vi.stubEnv("CLOUDFLARE_PREVIEW_BUILD", "true");
		writeSource("src/index.ts");
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig((ctx) => ({ worker: {",
				"  name: ctx.isPreview ? 'preview-worker' : 'production-worker',",
				"  entrypoint: './src/index.ts',",
				"  compatibilityDate: '2024-12-30',",
				"} }));",
			].join("\n")
		);

		const result = (await resolvePluginConfig(
			{},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(result.environmentNameToWorkerMap.get("ssr")?.config.name).toBe(
			"preview-worker"
		);
	});

	test("preserves package entrypoints for Vite to resolve", async ({
		expect,
	}) => {
		const entrypoint = "@playground/main-resolution-package/entry";
		writeEntryConfig({ entrypoint });
		const result = (await resolvePluginConfig(
			{},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(
			result.environmentNameToWorkerMap.get("ssr")?.config.entrypoint
		).toBe(entrypoint);
	});

	test("preserves virtual module entrypoints for Vite to resolve", async ({
		expect,
	}) => {
		const entrypoint = "virtual:entry";
		writeEntryConfig({ entrypoint });
		const result = (await resolvePluginConfig(
			{},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(
			result.environmentNameToWorkerMap.get("ssr")?.config.entrypoint
		).toBe(entrypoint);
	});

	test.for(["src/index.ts", "./src/missing.ts"] as const)(
		"preserves the %s filesystem entrypoint for Vite to resolve",
		async (entrypoint, { expect }) => {
			writeEntryConfig({ entrypoint });
			const result = (await resolvePluginConfig(
				{},
				{ root },
				buildEnv
			)) as WorkersResolvedConfig;

			expect(
				result.environmentNameToWorkerMap.get(result.entryWorkerEnvironmentName)
					?.config.entrypoint
			).toBe(entrypoint);
		}
	);

	test("resolves an auxiliary Worker from the entry Worker config", async ({
		expect,
	}) => {
		writeEntryConfig({
			compatibilityFlags: ["nodejs_compat"],
		});
		writeSource("src/aux.ts");

		const result = (await resolvePluginConfig(
			{
				config(loadedConfig) {
					return {
						...loadedConfig,
						worker: {
							...loadedConfig.worker,
							compatibilityDate: "2025-02-02",
						},
					};
				},
				auxiliaryWorkers: [
					{
						viteEnvironment: { name: "auxiliary" },
						config: ({ entryWorkerConfig }) => ({
							name: `${entryWorkerConfig.name}-auxiliary-${entryWorkerConfig.compatibilityDate}`,
							entrypoint: "./src/aux.ts",
							compatibilityDate: "2025-01-15",
						}),
					},
				],
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		const auxiliary = result.environmentNameToWorkerMap.get("auxiliary");
		expect(auxiliary?.config).toMatchObject({
			name: "entry-worker-auxiliary-2025-02-02",
			entrypoint: "./src/aux.ts",
			compatibilityDate: "2025-01-15",
		});
		expect(auxiliary?.config.compatibilityFlags).toBeUndefined();
		expect(auxiliary?.directoryName).toBe("entry-worker-auxiliary-2025-02-02");
	});

	test("uses the returned configuration without merging the loaded configuration", async ({
		expect,
	}) => {
		writeEntryConfig({ compatibilityFlags: ["nodejs_compat"] });
		const result = (await resolvePluginConfig(
			{
				config(loadedConfig) {
					return {
						...loadedConfig,
						worker: {
							...loadedConfig.worker,
							name: `customized-${loadedConfig.worker.name}`,
							compatibilityFlags: ["global_fetch_strictly_public"],
						},
					};
				},
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		const entryWorker = result.environmentNameToWorkerMap.get("ssr");
		expect(entryWorker?.config.name).toBe("customized-entry-worker");
		expect(entryWorker?.config.compatibilityFlags).toEqual([
			"global_fetch_strictly_public",
		]);
	});

	test("customizes account settings, Containers, and the entry Worker together", async ({
		expect,
	}) => {
		const originalConfig: CloudflareConfig = {
			accountId: "original-account",
			worker: {
				name: "entry-worker",
				entrypoint: "./src/index.ts",
				compatibilityDate: "2024-12-30",
			},
			containers: [
				{
					name: "original-container",
					image: { reference: "docker.io/cloudflare/hello-world:latest" },
					maxInstances: 1,
				},
			],
		};
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			`export default ${JSON.stringify(originalConfig)};`
		);
		const customize = vi.fn(
			(loadedConfig: CloudflareConfig): CloudflareConfig => {
				return {
					...loadedConfig,
					accountId: "customized-account",
					complianceRegion: "fedramp-high",
					containers: [
						...(loadedConfig.containers ?? []),
						{
							name: "customized-container",
							image: { reference: "docker.io/cloudflare/hello-world:latest" },
							maxInstances: 2,
						},
					],
					worker: {
						...loadedConfig.worker,
						exports: {
							CustomContainer: {
								type: "durable-object",
								storage: "sqlite",
								container: "customized-container",
							},
						},
					},
				};
			}
		);
		const result = (await resolvePluginConfig(
			{ config: customize },
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(customize).toHaveBeenCalledExactlyOnceWith(originalConfig);
		expect(result.settings).toEqual({
			accountId: "customized-account",
			complianceRegion: "fedramp-high",
		});
		expect(result.containers.map(({ name }) => name)).toEqual([
			"original-container",
			"customized-container",
		]);
		expect(
			result.environmentNameToWorkerMap.get("ssr")?.config.exports
		).toEqual({
			CustomContainer: {
				type: "durable-object",
				storage: "sqlite",
				container: "customized-container",
			},
		});
	});

	test("validates customized Container configuration", async ({ expect }) => {
		writeEntryConfig();
		await expect(
			resolvePluginConfig(
				{
					config: (loadedConfig) => ({
						...loadedConfig,
						containers: [
							{ name: "invalid", image: { reference: "" }, maxInstances: 1 },
						],
					}),
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(/containers/);
	});

	describe.each([buildEnv, { mode: "development", command: "serve" as const }])(
		"customized Container relationships during $command",
		(viteEnv) => {
			test.for([
				{
					name: "duplicate Container names",
					config: (loadedConfig) => ({
						...loadedConfig,
						containers: [
							...(loadedConfig.containers ?? []),
							...(loadedConfig.containers ?? []),
						],
					}),
					error: /Container names must be unique/,
				},
				{
					name: "removing a linked Container",
					config: (loadedConfig) => ({ ...loadedConfig, containers: [] }),
					error: /referenced Container "api" is not included/,
				},
				{
					name: "renaming a linked Container without updating its reference",
					config: (loadedConfig) => ({
						...loadedConfig,
						containers: (loadedConfig.containers ?? []).map((container) => ({
							...container,
							name: "renamed-api",
						})),
					}),
					error: /referenced Container "api" is not included/,
				},
				{
					name: "linking multiple Durable Objects to the same Container",
					config(loadedConfig) {
						return {
							...loadedConfig,
							worker: {
								...loadedConfig.worker,
								exports: {
									...loadedConfig.worker.exports,
									Other: {
										type: "durable-object",
										storage: "sqlite",
										container: "api",
									},
								},
							},
						};
					},
					error: /already referenced by `worker.exports.Api`/,
				},
			] satisfies {
				name: string;
				config: NonNullable<PluginConfig["config"]>;
				error: RegExp;
			}[])("rejects $name", async ({ config, error }, { expect }) => {
				fs.writeFileSync(
					path.join(root, "cloudflare.config.ts"),
					[
						"import { defineConfig, defineContainer, exports as workerExports } from '@cloudflare/config';",
						"const api = defineContainer({ name: 'api', image: { dockerfile: './Dockerfile' } });",
						"export default defineConfig({",
						"  containers: [api],",
						"  worker: {",
						"    name: 'entry-worker', entrypoint: './src/index.ts', compatibilityDate: '2024-12-30',",
						"    exports: { Api: workerExports.durableObject({ storage: 'sqlite', container: api }) },",
						"  },",
						"});",
					].join("\n")
				);
				await expect(
					resolvePluginConfig(
						{ config, types: { generate: false } },
						{ root },
						viteEnv
					)
				).rejects.toMatchObject({
					issues: expect.arrayContaining([
						expect.objectContaining({ message: expect.stringMatching(error) }),
					]),
				});
			});
		}
	);

	test("requires a Worker in the customized configuration", async ({
		expect,
	}) => {
		writeEntryConfig();
		await expect(
			resolvePluginConfig(
				{
					// @ts-expect-error Verify runtime validation for callers that bypass the required Worker type.
					config: (loadedConfig) => ({ ...loadedConfig, worker: undefined }),
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow("The customized configuration must define a `worker`.");
	});

	test("resolves entry and auxiliary Workers configured only in Vite", async ({
		expect,
	}) => {
		writeSource("src/index.ts");
		writeSource("src/aux.ts");
		const result = await resolvePluginConfig(
			{
				config(loadedConfig) {
					return {
						...loadedConfig,
						worker: { ...loadedConfig.worker, entrypoint: "./src/index.ts" },
					};
				},
				auxiliaryWorkers: [
					{ config: createAuxiliaryWorkerConfig("viteOnlyWorker") },
				],
			},
			{ root },
			buildEnv
		);

		expect(result.type).toBe("workers");
		if (result.type === "workers") {
			expect(
				result.environmentNameToWorkerMap.get(result.entryWorkerEnvironmentName)
					?.config.entrypoint
			).toBe("./src/index.ts");
			expect(
				result.environmentNameToWorkerMap.get("viteOnlyWorker")?.config
					.entrypoint
			).toBe("./src/aux.ts");
			expect(result.configPaths).toEqual(new Set());
		}
	});

	test("skips type generation when cloudflare.config.ts does not exist", async ({
		expect,
	}) => {
		await resolvePluginConfig(
			{},
			{ root },
			{ mode: "development", command: "serve" }
		);

		expect(fs.existsSync(path.join(root, ".cloudflare/types/index.d.ts"))).toBe(
			false
		);
	});

	test("normalizes the auxiliary Worker Build Output directory", async ({
		expect,
	}) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		const result = (await resolvePluginConfig(
			{
				auxiliaryWorkers: [
					{ config: createAuxiliaryWorkerConfig("API-Production") },
				],
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(
			result.environmentNameToWorkerMap.get("API_Production")?.directoryName
		).toBe("api-production");
	});

	test.for([
		["default", "_default"],
		["prerender", "_prerender"],
	] as const)(
		"escapes the reserved %s auxiliary Worker Build Output directory",
		async ([workerName, expectedDirectoryName], { expect }) => {
			writeEntryConfig();
			writeSource("src/aux.ts");
			const result = (await resolvePluginConfig(
				{
					auxiliaryWorkers: [
						{ config: createAuxiliaryWorkerConfig(workerName) },
					],
				},
				{ root },
				buildEnv
			)) as WorkersResolvedConfig;

			expect(
				result.environmentNameToWorkerMap.get(workerName)?.directoryName
			).toBe(expectedDirectoryName);
		}
	);

	test("rejects auxiliary Worker Build Output directory collisions", async ({
		expect,
	}) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		await expect(
			resolvePluginConfig(
				{
					auxiliaryWorkers: [
						{ config: createAuxiliaryWorkerConfig("worker-a") },
						{ config: createAuxiliaryWorkerConfig("WORKER-A") },
					],
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(/both produce.*`worker-a`/);
	});

	test("rejects duplicate Worker names", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		await expect(
			resolvePluginConfig(
				{
					auxiliaryWorkers: [
						{ config: createAuxiliaryWorkerConfig("entry-worker") },
					],
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow('Duplicate Worker name: "entry-worker"');
	});

	test("includes every configured auxiliary Worker", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		const result = await resolvePluginConfig(
			{
				auxiliaryWorkers: [
					{ config: createAuxiliaryWorkerConfig("auxiliary-worker-a") },
					{ config: createAuxiliaryWorkerConfig("auxiliary-worker-b") },
				],
			},
			{ root },
			buildEnv
		);
		expect(result.type).toBe("workers");
		if (result.type === "workers") {
			expect(result.environmentNameToWorkerMap.has("auxiliary_worker_a")).toBe(
				true
			);
			expect(result.environmentNameToWorkerMap.has("auxiliary_worker_b")).toBe(
				true
			);
		}
	});

	test("requires an auxiliary Worker entrypoint", async ({ expect }) => {
		writeEntryConfig();
		await expect(
			resolvePluginConfig(
				{
					auxiliaryWorkers: [
						{
							config: {
								name: "auxiliary-worker",
								compatibilityDate: "2024-12-30",
							},
						},
					],
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(
			/Auxiliary and prerender Workers must configure an `entrypoint`/
		);
	});

	test("rejects assets on an auxiliary Worker", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		await expect(
			resolvePluginConfig(
				{
					auxiliaryWorkers: [
						{
							config: createAuxiliaryWorkerConfig("auxiliary-worker", {
								assets: {},
							}),
						},
					],
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(/assets are only supported by the default Worker/);
	});

	test("rejects assets on the prerender Worker", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/prerender.ts");
		await expect(
			resolvePluginConfig(
				{
					prerenderWorker: {
						config: {
							name: "prerender-worker",
							entrypoint: "./src/prerender.ts",
							compatibilityDate: "2024-12-30",
							assets: {},
						},
					},
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(/assets are only supported by the default Worker/);
	});

	test("resolves the prerender Worker during build", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/prerender.ts");
		const result = (await resolvePluginConfig(
			{
				prerenderWorker: {
					config: {
						name: "prerender-worker",
						entrypoint: "./src/prerender.ts",
						compatibilityDate: "2024-12-30",
					},
				},
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(result.prerenderWorkerEnvironmentName).toBe("prerender_worker");
		expect(
			result.environmentNameToWorkerMap.get("prerender_worker")?.config
				.entrypoint
		).toBe("./src/prerender.ts");
	});

	test("configures the prerender Worker from the entry Worker config", async ({
		expect,
	}) => {
		writeEntryConfig();
		writeSource("src/prerender.ts");
		const result = (await resolvePluginConfig(
			{
				prerenderWorker: {
					viteEnvironment: { name: "prerender" },
					config: ({ entryWorkerConfig }) => ({
						name: `prerender-${entryWorkerConfig.compatibilityDate}`,
						entrypoint: "./src/prerender.ts",
						compatibilityDate: "2025-01-15",
					}),
				},
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(
			result.environmentNameToWorkerMap.get("prerender")?.config.name
		).toBe("prerender-2024-12-30");
	});

	test("resolves an inline prerender Worker during build", async ({
		expect,
	}) => {
		writeEntryConfig();
		writeSource("src/prerender.ts");
		const result = (await resolvePluginConfig(
			{
				prerenderWorker: {
					config({ entryWorkerConfig }) {
						return {
							...entryWorkerConfig,
							name: "prerender-worker",
							entrypoint: "./src/prerender.ts",
						};
					},
				},
			},
			{ root },
			buildEnv
		)) as WorkersResolvedConfig;

		expect(result.prerenderWorkerEnvironmentName).toBe("prerender_worker");
		expect(
			result.environmentNameToWorkerMap.get("prerender_worker")?.config
				.entrypoint
		).toBe("./src/prerender.ts");
	});

	test("supports an assets-only entry Worker", async ({ expect }) => {
		writeEntryConfig({ assetsOnly: true });
		const result = (await resolvePluginConfig(
			{},
			{ root },
			buildEnv
		)) as AssetsOnlyResolvedConfig;

		expect(result.type).toBe("assets-only");
		expect(result.config).toMatchObject({
			name: "entry-worker",
			assets: {},
		});
	});

	test("supports an assets-only entry Worker without an assets config", async ({
		expect,
	}) => {
		writeEntryConfig({ noEntrypoint: true });
		const result = await resolvePluginConfig({}, { root }, buildEnv);

		expect(result.type).toBe("assets-only");
		if (result.type === "assets-only") {
			expect(result.config.assets).toBeUndefined();
		}
	});

	test("supports auxiliary Workers with an assets-only default export", async ({
		expect,
	}) => {
		writeEntryConfig({ assetsOnly: true });
		writeSource("src/aux.ts");
		const result = await resolvePluginConfig(
			{
				auxiliaryWorkers: [
					{ config: createAuxiliaryWorkerConfig("auxiliary-worker") },
				],
			},
			{ root },
			buildEnv
		);

		expect(result.type).toBe("assets-only");
		if (result.type === "assets-only") {
			expect(
				result.environmentNameToWorkerMap.get("auxiliary_worker")?.directoryName
			).toBe("auxiliary-worker");
		}
	});

	test("resolves Cloudflare environment files from Vite's envDir and exposes Cloudflare-prefixed values to process.env", async ({
		expect,
	}) => {
		writeEntryConfig();
		const envDir = path.join(root, "environment");
		fs.mkdirSync(envDir);
		fs.writeFileSync(
			path.join(envDir, ".env.production"),
			"CLOUDFLARE_ACCOUNT_ID=test-account-id"
		);
		fs.writeFileSync(
			path.join(envDir, ".dev.vars.production"),
			"CLOUDFLARE_ACCOUNT_ID=from-dev-vars"
		);
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", undefined);

		const result = await resolvePluginConfig(
			{},
			{ root, envDir: "environment" },
			buildEnv
		);

		expect(result.localEnv.values.CLOUDFLARE_ACCOUNT_ID).toBe(
			"test-account-id"
		);
		expect(result.devVars?.CLOUDFLARE_ACCOUNT_ID).toBe("from-dev-vars");
		expect(process.env.CLOUDFLARE_ACCOUNT_ID).toBe("test-account-id");
	});

	test("honours Vite's envDir false option", async ({ expect }) => {
		writeEntryConfig();
		fs.writeFileSync(
			path.join(root, ".env.production"),
			"CLOUDFLARE_ACCOUNT_ID=test-account-id"
		);

		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", undefined);

		const result = await resolvePluginConfig(
			{},
			{ root, envDir: false },
			buildEnv
		);

		expect(result.localEnv.values.CLOUDFLARE_ACCOUNT_ID).toBeUndefined();
	});

	// Vite's own `loadEnv` skips an environment file it cannot stat (for
	// example under a sandbox that denies reads of secret files), so a build
	// must not fail only because the Cloudflare plugin is added.
	test("skips an environment file that cannot be stat'ed (#17766)", async ({
		expect,
	}) => {
		writeEntryConfig();
		const deniedFile = path.join(root, ".env");
		fs.writeFileSync(deniedFile, "SECRET=value");
		fs.writeFileSync(path.join(root, ".env.local"), "LOCAL_VALUE=local");

		const actualStat = fs.promises.stat;
		vi.spyOn(fs.promises, "stat").mockImplementation(async (file, ...args) => {
			if (String(file) === deniedFile) {
				throw Object.assign(
					new Error(`EPERM: operation not permitted, stat '${deniedFile}'`),
					{ code: "EPERM", syscall: "stat", path: deniedFile }
				);
			}
			return (actualStat as (...a: unknown[]) => Promise<unknown>)(
				file,
				...args
			) as ReturnType<typeof actualStat>;
		});
		// Make the replaced `stat` visible to ES module imports of `node:fs/promises`
		syncBuiltinESMExports();
		try {
			const result = await resolvePluginConfig({}, { root }, buildEnv);

			expect(result.localEnv.values.SECRET).toBeUndefined();
			expect(result.localEnv.values.LOCAL_VALUE).toBe("local");
		} finally {
			vi.restoreAllMocks();
			syncBuiltinESMExports();
		}
	});

	test("updates Cloudflare-prefixed values in process.env when the config is reloaded", async ({
		expect,
	}) => {
		writeEntryConfig();
		const envFile = path.join(root, ".env.production");
		fs.writeFileSync(
			envFile,
			"CLOUDFLARE_ACCOUNT_ID=first-account\nCLOUDFLARE_API_TOKEN=first-token"
		);
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", undefined);
		vi.stubEnv("CLOUDFLARE_API_TOKEN", undefined);
		await resolvePluginConfig({}, { root }, buildEnv);

		// Vite reloads the config in the same process when an environment file changes
		fs.writeFileSync(envFile, "CLOUDFLARE_ACCOUNT_ID=second-account");
		const result = await resolvePluginConfig({}, { root }, buildEnv);

		expect(result.localEnv.values.CLOUDFLARE_ACCOUNT_ID).toBe("second-account");
		expect(process.env.CLOUDFLARE_ACCOUNT_ID).toBe("second-account");
		expect(process.env.CLOUDFLARE_API_TOKEN).toBeUndefined();
	});

	test("keeps Cloudflare-prefixed values not copied from environment files when the config is reloaded", async ({
		expect,
	}) => {
		writeEntryConfig();
		const envFile = path.join(root, ".env.production");
		fs.writeFileSync(
			envFile,
			"CLOUDFLARE_ACCOUNT_ID=file-account\nCLOUDFLARE_API_TOKEN=file-token"
		);
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "shell-account");
		vi.stubEnv("CLOUDFLARE_API_TOKEN", undefined);
		await resolvePluginConfig({}, { root }, buildEnv);

		vi.stubEnv("CLOUDFLARE_API_TOKEN", "later-token");
		fs.writeFileSync(envFile, "");
		const result = await resolvePluginConfig({}, { root }, buildEnv);

		expect(result.localEnv.values.CLOUDFLARE_ACCOUNT_ID).toBe("shell-account");
		expect(process.env.CLOUDFLARE_ACCOUNT_ID).toBe("shell-account");
		expect(process.env.CLOUDFLARE_API_TOKEN).toBe("later-token");
	});

	test("rejects duplicate Vite environment names", async ({ expect }) => {
		writeEntryConfig();
		writeSource("src/aux.ts");
		await expect(
			resolvePluginConfig(
				{
					viteEnvironment: { name: "worker" },
					auxiliaryWorkers: [
						{
							viteEnvironment: { name: "worker" },
							config: createAuxiliaryWorkerConfig("auxiliary-worker"),
						},
					],
				},
				{ root },
				buildEnv
			)
		).rejects.toThrow(/Duplicate Vite environment name: "worker"/);
	});

	test("resolves allowed mail for a Quick Tunnel", async ({ expect }) => {
		const result = await resolvePluginConfig(
			{
				tunnel: {
					autoStart: true,
					allowedMail: ["alice@example.com", "*@example.org"],
				},
			},
			{ root },
			{ mode: "development", command: "serve" }
		);

		expect(result.tunnel).toEqual({
			autoStart: true,
			name: undefined,
			allowedMail: ["alice@example.com", "*@example.org"],
		});
	});

	test("rejects allowed mail for a named tunnel", async ({ expect }) => {
		await expect(
			resolvePluginConfig(
				{
					tunnel: {
						name: "my-tunnel",
						allowedMail: ["alice@example.com"],
					},
				},
				{ root },
				{ mode: "development", command: "serve" }
			)
		).rejects.toThrow(
			"`tunnel.allowedMail` is only supported for Quick Tunnels"
		);
	});

	test("allows an empty allowed mail list for a named tunnel", async ({
		expect,
	}) => {
		const result = await resolvePluginConfig(
			{
				tunnel: {
					name: "my-tunnel",
					allowedMail: [],
				},
			},
			{ root },
			{ mode: "development", command: "serve" }
		);

		expect(result.tunnel).toEqual({
			autoStart: false,
			name: "my-tunnel",
			allowedMail: undefined,
		});
	});

	test("preview reads only the Build Output Specification", async ({
		expect,
	}) => {
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: { buildContext: { isPreview: false } },
			containers: [
				{
					name: "api",
					image: { localReference: "cloudflare-build/project/api:123" },
					maxInstances: 20,
				},
			],
			workers: [
				{
					config: {
						name: "preview-worker",
						compatibilityDate: "2024-12-30",
					},
					assetsDir: undefined,
					bundle: undefined,
				},
			],
		});

		const result = await resolvePluginConfig(
			{} satisfies PluginConfig,
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(result.type).toBe("preview");
		expect(readBuildOutputPreviewMock).toHaveBeenCalledWith(root, false);
		if (result.type === "preview") {
			expect(result.workers[0]?.config.name).toBe("preview-worker");
			expect(result.containers).toEqual([
				expect.objectContaining({
					name: "api",
					image: { localReference: "cloudflare-build/project/api:123" },
				}),
			]);
		}
	});

	test("preview selects the prerender Build Output during a build", async ({
		expect,
	}) => {
		vi.stubEnv("CLOUDFLARE_VITE_BUILD", "true");
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: { buildContext: { isPreview: false } },
			containers: [],
			workers: [],
		});

		await resolvePluginConfig(
			{} satisfies PluginConfig,
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(readBuildOutputPreviewMock).toHaveBeenCalledWith(root, true);
	});

	test("preview keeps Containers during a build when `containers` is `false`", async ({
		expect,
	}) => {
		vi.stubEnv("CLOUDFLARE_VITE_BUILD", "true");
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: { buildContext: { isPreview: false } },
			containers: [],
			workers: [],
		});

		const result = await resolvePluginConfig(
			{ containers: false } satisfies PluginConfig,
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(result.enableContainers).toBe(true);
	});

	test("preview loads local env using the mode recorded in Build Output", async ({
		expect,
	}) => {
		fs.writeFileSync(
			path.join(root, ".env.production"),
			"PREVIEW_MODE_VALUE=preview-mode"
		);
		fs.writeFileSync(
			path.join(root, ".env.staging"),
			"PREVIEW_MODE_VALUE=build-mode"
		);
		fs.writeFileSync(
			path.join(root, ".dev.vars.production"),
			"PREVIEW_SECRET=preview-mode"
		);
		fs.writeFileSync(
			path.join(root, ".dev.vars.staging"),
			"PREVIEW_SECRET=build-mode"
		);
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: {
				buildContext: { isPreview: false, mode: "staging" },
			},
			containers: [],
			workers: [
				{
					config: {
						name: "preview-worker",
						compatibilityDate: "2024-12-30",
					},
					assetsDir: undefined,
					bundle: undefined,
				},
			],
		});

		const result = await resolvePluginConfig(
			{} satisfies PluginConfig,
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(result.type).toBe("preview");
		expect(result.localEnv.values.PREVIEW_MODE_VALUE).toBe("build-mode");
		expect(result.devVars?.PREVIEW_SECRET).toBe("build-mode");
		if (result.type === "preview") {
			expect(result.mode).toBe("staging");
		}
	});

	test("preview loads local env without a mode when Build Output records none", async ({
		expect,
	}) => {
		fs.writeFileSync(path.join(root, ".env"), "PREVIEW_MODE_VALUE=no-mode");
		fs.writeFileSync(
			path.join(root, ".env.production"),
			"PREVIEW_MODE_VALUE=preview-mode"
		);
		fs.writeFileSync(path.join(root, ".dev.vars"), "PREVIEW_SECRET=no-mode");
		fs.writeFileSync(
			path.join(root, ".dev.vars.production"),
			"PREVIEW_SECRET=preview-mode"
		);
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: { buildContext: { isPreview: false } },
			containers: [],
			workers: [
				{
					config: {
						name: "preview-worker",
						compatibilityDate: "2024-12-30",
					},
					assetsDir: undefined,
					bundle: undefined,
				},
			],
		});

		const result = await resolvePluginConfig(
			{} satisfies PluginConfig,
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(result.type).toBe("preview");
		expect(result.localEnv.values.PREVIEW_MODE_VALUE).toBe("no-mode");
		expect(result.devVars?.PREVIEW_SECRET).toBe("no-mode");
		if (result.type === "preview") {
			expect(result.mode).toBeUndefined();
		}
	});

	test("preview uses all Workers read from Build Output", async ({
		expect,
	}) => {
		readBuildOutputPreviewMock.mockResolvedValue({
			rootConfig: { buildContext: { isPreview: false } },
			containers: [],
			workers: [
				{
					config: {
						name: "entry-worker",
						compatibilityDate: "2024-12-30",
					},
					assetsDir: undefined,
					bundle: undefined,
				},
			],
		});
		const result = await resolvePluginConfig(
			{
				auxiliaryWorkers: [
					{ config: createAuxiliaryWorkerConfig("ignored-during-preview") },
				],
			},
			{ root },
			{ mode: "production", command: "serve", isPreview: true }
		);

		expect(result.type).toBe("preview");
		if (result.type === "preview") {
			expect(result.workers).toHaveLength(1);
			expect(result.workers[0]?.config.name).toBe("entry-worker");
		}
	});
});
