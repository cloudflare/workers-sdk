import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { verifyDockerInstalled } from "@cloudflare/containers-shared";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { stripAnsi } from "../src/preview/box";
import { previewBuildOutput } from "../src/preview/preview";
import { logger } from "../src/shared/context";
import type {
	PreviewBuildOutput,
	PreviewOptions,
} from "../src/preview/preview";
import type {
	ParsedBuildOutputRootConfig,
	ParsedBuildOutputWorkerConfig,
} from "@cloudflare/config";

const mocks = vi.hoisted(() => ({
	createPreview: vi.fn(),
	createPreviewDeployment: vi.fn(),
	createPreviewParentWorker: vi.fn(),
	editPreview: vi.fn(),
	getPreview: vi.fn(),
	getPreviewBaseConfig: vi.fn(),
	getPreviewDeployment: vi.fn(),
	syncAssets: vi.fn(),
}));

vi.mock("../src/preview/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/preview/api")>()),
	createPreview: mocks.createPreview,
	createPreviewDeployment: mocks.createPreviewDeployment,
	createPreviewParentWorker: mocks.createPreviewParentWorker,
	editPreview: mocks.editPreview,
	getPreview: mocks.getPreview,
	getPreviewBaseConfig: mocks.getPreviewBaseConfig,
	getPreviewDeployment: mocks.getPreviewDeployment,
}));

vi.mock("../src/deploy/helpers/assets", () => ({
	syncAssets: mocks.syncAssets,
}));

vi.mock("@cloudflare/containers-shared", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/containers-shared")>()),
	verifyDockerInstalled: vi.fn(),
}));

vi.mock("../src/shared/context", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/shared/context")>()),
	logger: {
		log: vi.fn(),
		warn: vi.fn(),
	},
}));

const previewResource = {
	id: "preview-id",
	name: "feature",
	slug: "feature",
	worker_name: "preview-worker",
	created_on: "2026-09-17T00:00:00Z",
	updated_on: "2026-09-17T00:00:00Z",
};

const deploymentResource = {
	id: "deployment-id",
	preview_id: "preview-id",
	preview_name: "feature",
	created_on: "2026-09-17T00:00:00Z",
};

const buildResult: PreviewBuildOutput["buildResult"] = {
	resolvedEntryPointPath: "/tmp/index.js",
	mainModuleName: "index.js",
	bundleType: "esm",
	content: "export default {};",
	modules: [],
	sourceMaps: undefined,
	dependencies: {},
};

const validRootConfig = { buildContext: { isPreview: true } } as const;

function buildOutputConfig(
	overrides: Partial<ParsedBuildOutputWorkerConfig> = {}
): ParsedBuildOutputWorkerConfig {
	return {
		name: "preview-worker",
		compatibilityDate: "2026-09-17",
		...overrides,
	};
}

function uploadPreview(
	config: ParsedBuildOutputWorkerConfig,
	assets?: PreviewBuildOutput["assets"]
) {
	return previewBuildOutput(
		"account-id",
		{ name: "feature", json: true },
		{ workerConfig: config, rootConfig: validRootConfig, buildResult, assets }
	);
}

describe("previewBuildOutput", () => {
	runInTempDir();

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getPreview.mockResolvedValue(previewResource);
		mocks.getPreviewBaseConfig.mockResolvedValue({});
		mocks.getPreviewDeployment.mockResolvedValue(deploymentResource);
		mocks.editPreview.mockResolvedValue(previewResource);
		mocks.createPreview.mockResolvedValue(previewResource);
		mocks.createPreviewParentWorker.mockResolvedValue(undefined);
		mocks.createPreviewDeployment.mockResolvedValue(deploymentResource);
		mocks.syncAssets.mockResolvedValue({ jwt: "asset-token" });
	});

	it("uploads only bindings and settings from resolved Build Output", async ({
		expect,
	}) => {
		await uploadPreview(
			buildOutputConfig({
				compatibilityFlags: ["nodejs_compat"],
				env: {
					PREVIEW_KV: { type: "kv", id: "preview-kv-id" },
					SERVICE: {
						type: "worker",
						worker: "service-worker",
						props: { greeting: "hello" },
					},
					MEMORY: { type: "agent-memory", namespace: "memory" },
					VPC: { type: "vpc-network", tunnelId: "tunnel-id" },
					VPC_NETWORK: { type: "vpc-network", networkId: "network-id" },
					LOG: { type: "logfwdr", destination: "log-destination" },
				},
				exports: {
					PreviewDO: { type: "durable-object", storage: "sqlite" },
				},
				limits: { cpuMs: 50 },
				cache: { enabled: true, crossVersionCache: true },
				placement: { mode: "smart" },
				assets: {
					htmlHandling: "auto-trailing-slash",
					basePath: "/docs",
					runWorkerFirst: true,
				},
				observability: { enabled: true },
				logpush: true,
				tailConsumers: [{ worker: "tail-worker" }],
			}),
			{
				directory: "/tmp/assets",
			}
		);

		expect(mocks.editPreview).toHaveBeenCalledWith(
			expect.objectContaining({ name: "preview-worker" }),
			"account-id",
			"preview-worker",
			"feature",
			{
				observability: { enabled: true },
				logpush: true,
				tail_consumers: [{ name: "tail-worker" }],
			}
		);
		expect(mocks.createPreviewDeployment).toHaveBeenCalledOnce();
		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).toMatchObject({
			main_module: "index.js",
			compatibility_date: "2026-09-17",
			compatibility_flags: ["nodejs_compat"],
			limits: { cpu_ms: 50 },
			cache: { enabled: true, cross_version_cache: true },
			placement: { mode: "smart" },
			env: {
				PREVIEW_KV: { type: "kv_namespace", namespace_id: "preview-kv-id" },
				SERVICE: {
					type: "service",
					service: "service-worker",
					props: { greeting: "hello" },
				},
				MEMORY: { type: "agent_memory", namespace: "memory" },
				VPC: { type: "vpc_network", tunnel_id: "tunnel-id" },
				VPC_NETWORK: { type: "vpc_network", network_id: "network-id" },
				LOG: { type: "logfwdr", destination: "log-destination" },
			},
			exports: {
				PreviewDO: { type: "durable-object", storage: "sqlite" },
			},
			assets: {
				jwt: "asset-token",
				config: {
					html_handling: "auto-trailing-slash",
					base_path: "/docs",
					run_worker_first: true,
				},
			},
		});
		expect(request).not.toHaveProperty("migrations");
	});

	it("deploys Build Output Containers through the caller callbacks", async ({
		expect,
	}) => {
		const normalisedContainerConfig = [
			{
				name: "preview-worker_feature_ContainerDO",
				class_name: "ContainerDO",
			},
		];
		const getNormalizedContainerOptions = vi
			.fn()
			.mockResolvedValue(normalisedContainerConfig);
		const deployPreviewContainers = vi.fn().mockResolvedValue(undefined);
		const options: PreviewOptions = {
			getNormalizedContainerOptions,
			deployPreviewContainers,
		};

		await previewBuildOutput(
			"account-id",
			{ name: "feature", json: true },
			{
				workerConfig: buildOutputConfig({
					exports: {
						ContainerDO: {
							type: "durable-object",
							storage: "sqlite",
							container: "api-container",
						},
					},
				}),
				rootConfig: validRootConfig,
				buildResult,
				containers: [
					{
						name: "api-container",
						image: { reference: "registry.cloudflare.com/api:latest" },
						maxInstances: 1,
					},
				],
			},
			options
		);

		expect(getNormalizedContainerOptions).toHaveBeenCalledWith(
			expect.objectContaining({
				account_id: "account-id",
				containers: [
					{
						name: "preview-worker_feature_ContainerDO",
						class_name: "ContainerDO",
						image: "registry.cloudflare.com/api:latest",
						max_instances: 1,
					},
				],
				durable_objects: { bindings: [] },
				exports: {
					ContainerDO: {
						type: "durable-object",
						storage: "sqlite",
						container: "api-container",
					},
				},
			}),
			{ dryRun: false }
		);
		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).toMatchObject({
			containers: [{ class_name: "ContainerDO" }],
			exports: {
				ContainerDO: { type: "durable-object", storage: "sqlite" },
			},
		});
		expect(request.exports?.ContainerDO).not.toHaveProperty("container");
		expect(deployPreviewContainers).toHaveBeenCalledWith(
			expect.objectContaining({
				containers: [
					expect.objectContaining({
						name: "preview-worker_feature_ContainerDO",
					}),
				],
			}),
			normalisedContainerConfig,
			deploymentResource,
			"account-id",
			{ quiet: true, localImageReferences: new Map() }
		);
	});

	it("deploys local Build Output image references through the caller callbacks", async ({
		expect,
	}) => {
		const getNormalizedContainerOptions = vi.fn().mockResolvedValue([
			{
				name: "preview-worker_feature_ContainerDO",
				class_name: "ContainerDO",
			},
		]);
		const deployPreviewContainers = vi.fn().mockResolvedValue(undefined);

		await previewBuildOutput(
			"account-id",
			{ name: "feature", json: true },
			{
				workerConfig: buildOutputConfig({
					exports: {
						ContainerDO: {
							type: "durable-object",
							storage: "sqlite",
							container: "api-container",
						},
					},
				}),
				rootConfig: validRootConfig,
				buildResult,
				containers: [
					{
						name: "api-container",
						image: { localReference: "api-container:latest" },
						maxInstances: 1,
					},
				],
			},
			{ getNormalizedContainerOptions, deployPreviewContainers }
		);
		expect(verifyDockerInstalled).toHaveBeenCalledOnce();

		expect(getNormalizedContainerOptions).toHaveBeenCalledWith(
			expect.objectContaining({
				containers: [
					expect.objectContaining({ image: "api-container:latest" }),
				],
			}),
			{ dryRun: false }
		);
		expect(deployPreviewContainers).toHaveBeenCalledWith(
			expect.anything(),
			[
				{
					name: "preview-worker_feature_ContainerDO",
					class_name: "ContainerDO",
				},
			],
			deploymentResource,
			"account-id",
			{
				quiet: true,
				localImageReferences: new Map([
					["ContainerDO", "api-container:latest"],
				]),
			}
		);
	});

	it("checks Docker before uploading a Preview with a local image", async ({
		expect,
	}) => {
		vi.mocked(verifyDockerInstalled).mockRejectedValueOnce(
			new Error("Docker unavailable")
		);

		await expect(
			previewBuildOutput(
				"account-id",
				{ name: "feature", json: true },
				{
					workerConfig: buildOutputConfig({
						exports: {
							ContainerDO: {
								type: "durable-object",
								storage: "sqlite",
								container: "api-container",
							},
						},
					}),
					rootConfig: validRootConfig,
					buildResult,
					containers: [
						{
							name: "api-container",
							image: { localReference: "api-container:latest" },
							maxInstances: 1,
						},
					],
				},
				{
					getNormalizedContainerOptions: vi.fn().mockResolvedValue([
						{
							name: "preview-worker_feature_ContainerDO",
							class_name: "ContainerDO",
						},
					]),
					deployPreviewContainers: vi.fn(),
				}
			)
		).rejects.toThrow("Docker unavailable");
		expect(mocks.createPreviewDeployment).not.toHaveBeenCalled();
	});

	it("rejects Durable Object-managed Build Output Containers", async ({
		expect,
	}) => {
		await expect(
			previewBuildOutput(
				"account-id",
				{ name: "feature", json: true },
				{
					workerConfig: buildOutputConfig(),
					rootConfig: validRootConfig,
					buildResult,
					containers: [
						{
							name: "api-container",
							schedulingPolicy: "durable-object",
						},
					],
				}
			)
		).rejects.toThrow(/don't support Durable Object-managed Containers/);
		expect(mocks.getPreview).not.toHaveBeenCalled();
	});

	it("requires container callbacks before creating a Preview", async ({
		expect,
	}) => {
		await expect(
			previewBuildOutput(
				"account-id",
				{ name: "feature", json: true },
				{
					workerConfig: buildOutputConfig({
						exports: {
							ContainerDO: {
								type: "durable-object",
								storage: "sqlite",
								container: "api-container",
							},
						},
					}),
					rootConfig: validRootConfig,
					buildResult,
					containers: [
						{
							name: "api-container",
							image: { reference: "registry.cloudflare.com/api:latest" },
							maxInstances: 1,
						},
					],
				}
			)
		).rejects.toThrow(/require container deployment callbacks/);
		expect(mocks.getPreview).not.toHaveBeenCalled();
	});

	it("rejects Container-backed exports missing from Build Output", async ({
		expect,
	}) => {
		await expect(
			previewBuildOutput(
				"account-id",
				{ name: "feature", json: true },
				{
					workerConfig: buildOutputConfig({
						exports: {
							ContainerDO: {
								type: "durable-object",
								storage: "sqlite",
								container: "api-container",
							},
						},
					}),
					rootConfig: validRootConfig,
					buildResult,
				},
				{
					getNormalizedContainerOptions: vi.fn(),
					deployPreviewContainers: vi.fn(),
				}
			)
		).rejects.toThrow(/was not included in the Build Output/);
		expect(mocks.getPreview).not.toHaveBeenCalled();
	});

	it("keeps Preview base config enabled when Build Output omits settings", async ({
		expect,
	}) => {
		mocks.getPreview.mockRejectedValue({ code: 10007 });
		await uploadPreview(buildOutputConfig({ tailConsumers: [] }));

		expect(mocks.createPreview).toHaveBeenCalledWith(
			expect.objectContaining({ name: "preview-worker" }),
			"account-id",
			"preview-worker",
			{ name: "feature", tail_consumers: [] },
			{ ignoreBaseConfig: false }
		);
		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).not.toHaveProperty("env");
		expect(request).not.toHaveProperty("compatibility_flags");
		expect(request).not.toHaveProperty("exports");
		expect(request).not.toHaveProperty("limits");
		expect(request).not.toHaveProperty("cache");
		expect(request).not.toHaveProperty("placement");
		expect(mocks.createPreviewDeployment.mock.calls[0]).toHaveLength(5);
		expect(mocks.createPreviewParentWorker).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "preview-worker",
				workers_dev: false,
				preview_urls: true,
			}),
			"account-id",
			"preview-worker",
			false,
			true
		);
		expect(mocks.editPreview).toHaveBeenCalledWith(
			expect.anything(),
			"account-id",
			"preview-worker",
			"feature",
			{ tail_consumers: [] }
		);
	});

	it("applies explicit disabled Preview settings", async ({ expect }) => {
		await uploadPreview(
			buildOutputConfig({
				observability: { enabled: false },
				logpush: false,
				tailConsumers: [],
			})
		);

		expect(mocks.editPreview).toHaveBeenCalledWith(
			expect.anything(),
			"account-id",
			"preview-worker",
			"feature",
			{
				observability: { enabled: false },
				logpush: false,
				tail_consumers: [],
			}
		);
	});

	it("uploads assets-only output with its routing files", async ({
		expect,
	}) => {
		const directory = path.join(process.cwd(), "assets");
		mkdirSync(directory);
		writeFileSync(path.join(directory, "_headers"), "/assets/*\n  X-Test: yes");
		writeFileSync(path.join(directory, "_redirects"), "/old /new 301");

		await previewBuildOutput(
			"account-id",
			{ name: "feature", json: true },
			{
				workerConfig: buildOutputConfig({ assets: {} }),
				rootConfig: validRootConfig,
				assets: { directory },
			}
		);

		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).not.toHaveProperty("main_module");
		expect(request).toMatchObject({
			assets: { jwt: "asset-token" },
			modules: [
				{
					name: "_headers",
					content_type: "text/plain",
					content: "/assets/*\n  X-Test: yes",
				},
				{
					name: "_redirects",
					content_type: "text/plain",
					content: "/old /new 301",
				},
			],
		});
	});

	it("preserves a nested main module path", async ({ expect }) => {
		await previewBuildOutput(
			"account-id",
			{ name: "feature", json: true },
			{
				workerConfig: buildOutputConfig({
					manifest: {
						type: "complete",
						mainModule: "server/index.js",
						modules: {
							"server/index.js": { type: "esm" },
							"server/chunk.js": { type: "esm" },
						},
					},
				}),
				rootConfig: validRootConfig,
				buildResult: {
					...buildResult,
					resolvedEntryPointPath: "/tmp/bundle/server/index.js",
					mainModuleName: "server/index.js",
					content: 'import "./chunk.js";',
					modules: [
						{
							name: "server/chunk.js",
							filePath: "/tmp/bundle/server/chunk.js",
							content: "export {};",
							type: "esm",
						},
					],
				},
			}
		);

		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request.main_module).toBe("server/index.js");
		expect(request.modules).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "server/index.js" }),
				expect.objectContaining({ name: "server/chunk.js" }),
			])
		);
	});

	it("inherits resource bindings without identifiers", async ({ expect }) => {
		await uploadPreview(
			buildOutputConfig({
				env: {
					KV: { type: "kv" },
					D1: { type: "d1" },
					R2: { type: "r2" },
				},
			})
		);

		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).not.toHaveProperty("env");
	});

	it("warns in JSON mode about bindings without identifiers that the Preview base config doesn't define", async ({
		expect,
	}) => {
		mocks.getPreviewBaseConfig.mockResolvedValue({
			env: { D1: { type: "d1", database_id: "base-d1-id" } },
		});

		await uploadPreview(
			buildOutputConfig({
				env: {
					KV: { type: "kv" },
					D1: { type: "d1" },
					R2: { type: "r2" },
					PREVIEW_KV: { type: "kv", id: "preview-kv-id" },
				},
			})
		);

		expect(mocks.getPreviewBaseConfig).toHaveBeenCalledWith(
			expect.objectContaining({ name: "preview-worker" }),
			"account-id",
			"preview-worker"
		);
		expect(logger.warn).toHaveBeenCalledOnce();
		expect(stripAnsi(String(vi.mocked(logger.warn).mock.calls[0]?.[0])))
			.toMatchInlineSnapshot(`
				"These bindings have no resource ID, so they were left out of this Preview, and the Preview base config doesn't define them either:

				  KV  KV Namespace
				  R2  R2 Bucket

				Code that uses these bindings will fail in the Preview. Set a resource ID on these bindings for Previews, or add them to the Preview base config.

				Configuration: https://developers.cloudflare.com/workers/previews/configuration/
				Resources: https://developers.cloudflare.com/workers/previews/resources/"
			`);
	});

	it("does not warn when the Preview base config defines bindings without identifiers", async ({
		expect,
	}) => {
		mocks.getPreviewBaseConfig.mockResolvedValue({
			env: { KV: { type: "kv_namespace", namespace_id: "base-kv-id" } },
		});

		await uploadPreview(buildOutputConfig({ env: { KV: { type: "kv" } } }));

		expect(logger.warn).not.toHaveBeenCalled();
	});

	it("still resolves when the Preview base config can't be read", async ({
		expect,
	}) => {
		mocks.getPreviewBaseConfig.mockRejectedValue(new Error("Internal error"));

		await expect(
			uploadPreview(buildOutputConfig({ env: { KV: { type: "kv" } } }))
		).resolves.toMatchObject({ deployment: deploymentResource });
		expect(logger.warn).toHaveBeenCalledOnce();
		expect(stripAnsi(String(vi.mocked(logger.warn).mock.calls[0]?.[0])))
			.toMatchInlineSnapshot(`
				"These bindings have no resource ID, so they were left out of this Preview. The Preview base config could not be retrieved to check whether it defines them:

				  KV  KV Namespace"
			`);
	});

	it("does not read the Preview base config when every binding has an identifier", async ({
		expect,
	}) => {
		await uploadPreview(
			buildOutputConfig({
				env: { PREVIEW_KV: { type: "kv", id: "preview-kv-id" } },
			})
		);

		expect(mocks.getPreviewBaseConfig).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it("keeps secrets from the latest deployment of an existing Preview", async ({
		expect,
	}) => {
		mocks.getPreviewDeployment.mockResolvedValue({
			...deploymentResource,
			env: {
				API_KEY: { type: "secret_text" },
				MODE: { type: "plain_text", text: "old" },
			},
		});

		await uploadPreview(buildOutputConfig());

		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request.env).toEqual({ API_KEY: { type: "inherit" } });
	});

	it("uploads secrets from a secrets file", async ({ expect }) => {
		writeFileSync(".env.preview", "API_KEY=new-key\nTOKEN=token\n");
		mocks.getPreviewDeployment.mockResolvedValue({
			...deploymentResource,
			env: { API_KEY: { type: "secret_text" } },
		});
		mocks.createPreviewDeployment.mockResolvedValue({
			...deploymentResource,
			env: { TOKEN: { type: "secret_text", text: "token" } },
		});

		const result = await previewBuildOutput(
			"account-id",
			{ name: "feature", json: true, secretsFile: ".env.preview" },
			{
				workerConfig: buildOutputConfig(),
				rootConfig: validRootConfig,
				buildResult,
			}
		);

		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request.env).toEqual({
			API_KEY: { type: "secret_text", text: "new-key" },
			TOKEN: { type: "secret_text", text: "token" },
		});
		expect(result.deployment.env).toEqual({ TOKEN: { type: "secret_text" } });
	});

	it("recovers when concurrent builds create the same Preview name", async ({
		expect,
	}) => {
		let previewExists = false;
		let initialReads = 0;
		let releaseReads: () => void = () => {};
		const initialReadsComplete = new Promise<void>((resolve) => {
			releaseReads = resolve;
		});

		mocks.getPreview.mockImplementation(async () => {
			if (!previewExists) {
				initialReads++;
				if (initialReads === 2) {
					releaseReads();
				}
				await initialReadsComplete;
				throw Object.assign(new Error("Preview not found"), { code: 10025 });
			}
			return previewResource;
		});
		mocks.createPreview.mockImplementation(async () => {
			if (previewExists) {
				throw Object.assign(new Error("Preview name already exists"), {
					code: 100338,
				});
			}
			previewExists = true;
			return previewResource;
		});

		const output = buildOutputConfig({
			observability: { enabled: true },
		});
		const results = await Promise.all([
			uploadPreview(output),
			uploadPreview(output),
		]);

		expect(results.map(({ isNewPreview }) => isNewPreview)).toEqual([
			true,
			false,
		]);
		expect(mocks.getPreview).toHaveBeenCalledTimes(3);
		expect(mocks.createPreview).toHaveBeenCalledTimes(2);
		expect(mocks.editPreview).toHaveBeenCalledWith(
			expect.anything(),
			"account-id",
			"preview-worker",
			"feature",
			{ observability: { enabled: true } }
		);
		expect(mocks.createPreviewDeployment).toHaveBeenCalledTimes(2);
	});

	it("preserves a non-conflict create Preview error", async ({ expect }) => {
		mocks.getPreview.mockRejectedValueOnce(
			Object.assign(new Error("Preview not found"), { code: 10025 })
		);
		mocks.createPreview.mockRejectedValueOnce(
			Object.assign(new Error("Permission denied"), { code: 10000 })
		);

		await expect(uploadPreview(buildOutputConfig())).rejects.toThrow(
			"Permission denied"
		);
		expect(mocks.getPreview).toHaveBeenCalledOnce();
		expect(mocks.createPreviewDeployment).not.toHaveBeenCalled();
	});

	it("fails safely when a conflicting Preview still cannot be read", async ({
		expect,
	}) => {
		mocks.getPreview.mockRejectedValue(
			Object.assign(new Error("Preview not found"), { code: 10025 })
		);
		mocks.createPreview.mockRejectedValueOnce(
			Object.assign(new Error("Preview name already exists"), {
				code: 100338,
			})
		);

		await expect(uploadPreview(buildOutputConfig())).rejects.toThrow(
			"Preview not found"
		);
		expect(mocks.createPreview).toHaveBeenCalledOnce();
		expect(mocks.getPreview).toHaveBeenCalledTimes(2);
		expect(mocks.createPreviewDeployment).not.toHaveBeenCalled();
	});

	it("does not look up the latest deployment of a new Preview", async ({
		expect,
	}) => {
		mocks.getPreview.mockRejectedValue(
			Object.assign(new Error("Preview not found"), { code: 10025 })
		);

		await uploadPreview(buildOutputConfig());

		expect(mocks.createPreview).toHaveBeenCalled();
		expect(mocks.getPreviewDeployment).not.toHaveBeenCalled();
	});

	it("does not deploy when the latest deployment cannot be read", async ({
		expect,
	}) => {
		mocks.getPreviewDeployment.mockRejectedValue(new Error("Internal error"));

		await expect(uploadPreview(buildOutputConfig())).rejects.toThrow(
			"Internal error"
		);
		expect(mocks.createPreviewDeployment).not.toHaveBeenCalled();
	});

	it.for<[string, ParsedBuildOutputRootConfig | undefined]>([
		["missing", undefined],
		["non-Preview", { buildContext: { isPreview: false } }],
	])("rejects $0 Preview intent", async ([, rootConfig], { expect }) => {
		const invalidBuildOutput = {
			workerConfig: buildOutputConfig(),
			rootConfig,
			buildResult,
		} as unknown as PreviewBuildOutput;
		await expect(
			previewBuildOutput(
				"account-id",
				{ name: "feature", json: true },
				invalidBuildOutput
			)
		).rejects.toThrow(/Preview build/);
		expect(mocks.getPreview).not.toHaveBeenCalled();
	});

	it.for<NonNullable<ParsedBuildOutputWorkerConfig["domains"]>>([
		["example.com"],
		[{ hostname: "example.com", production: true, previews: false }],
		[{ hostname: "previews.example.com", production: false, previews: true }],
		[{ hostname: "example.com", production: true, previews: true }],
	])("uses parent hosting with domains %j", async (domains, { expect }) => {
		const config = buildOutputConfig({ domains });
		const preview = {
			...previewResource,
			urls: ["https://feature.previews.example.com"],
		};
		const deployment = {
			...deploymentResource,
			urls: ["https://deployment-id-feature.previews.example.com"],
		};
		mocks.getPreview.mockResolvedValue(preview);
		mocks.getPreviewDeployment.mockResolvedValue(deployment);
		mocks.createPreviewDeployment.mockResolvedValue(deployment);

		const result = await uploadPreview(config);

		expect(result).toMatchObject({ preview, deployment });
		expect(mocks.createPreviewDeployment).toHaveBeenCalledOnce();
		const request = mocks.createPreviewDeployment.mock.calls[0]?.[4];
		expect(request).toMatchObject({ main_module: "index.js" });
		expect(request).not.toHaveProperty("domains");
		expect(request).not.toHaveProperty("routes");
		expect(mocks.createPreviewParentWorker).not.toHaveBeenCalled();
		expect(config.domains).toEqual(domains);
	});

	it.for<[string, Partial<ParsedBuildOutputWorkerConfig>]>([
		["triggers", { triggers: [{ type: "scheduled", schedule: "0 * * * *" }] }],
		[
			"streaming tail consumers",
			{
				experimental: {
					streamingTailConsumers: [{ worker: "tail-worker" }],
				},
			},
		],
		["unsafe metadata", { unsafe: { metadata: { custom: true } } }],
		[
			"Cap'n Proto schemas",
			{ unsafe: { capnp: { compiledSchema: "schema.bin" } } },
		],
	])("rejects $0 before calling the API", async ([, config], { expect }) => {
		await expect(uploadPreview(buildOutputConfig(config))).rejects.toThrow(
			/don't support/
		);
		expect(mocks.getPreview).not.toHaveBeenCalled();
	});
});
