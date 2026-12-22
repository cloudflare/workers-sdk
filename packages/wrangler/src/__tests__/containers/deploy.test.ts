import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
	ApplicationAffinityHardwareGeneration,
	ContainerImagePreparationStatus,
	getCloudflareContainerRegistry,
	InstanceType,
	SchedulingPolicy,
} from "@cloudflare/containers-shared";
import {
	runInTempDir,
	writeRedirectedWranglerConfig,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { clearCachedAccount } from "../../cloudchamber/locations";
import { clearOutputFilePath } from "../../output";
import * as user from "../../user";
import { mockAccountV4 as mockContainersAccount } from "../cloudchamber/utils";
import { mockServiceScriptData } from "../deploy/helpers";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockCLIOutput } from "../helpers/mock-cli-output";
import { mockConsoleMethods } from "../helpers/mock-console";
import { mockLegacyScriptData } from "../helpers/mock-legacy-script";
import { mockUploadWorkerRequest } from "../helpers/mock-upload-worker";
import { mockSubDomainRequest } from "../helpers/mock-workers-subdomain";
import {
	createFetchResult,
	msw,
	mswSuccessDeploymentScriptMetadata,
	mswSuccessOauthHandlers,
	mswSuccessUserHandlers,
} from "../helpers/msw";
import { mswListNewDeploymentsLatestFull } from "../helpers/msw/handlers/versions";
import { runWrangler } from "../helpers/run-wrangler";
import type {
	AccountRegistryToken,
	Application,
	CreateApplicationRequest,
	CreateDurableObjectApplicationRequest,
	ImageRegistryCredentialsConfiguration,
} from "@cloudflare/containers-shared";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { ChildProcess } from "node:child_process";
import type { ExpectStatic } from "vitest";

vi.mock("node:child_process");

const TEST_CONTAINER_BUILD_TAG =
	"wrangler-11111111-1111-4111-8111-111111111111";

describe("wrangler deploy with containers", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	const cliStd = mockCLIOutput();
	mockAccountId();
	mockApiToken();
	beforeEach(() => {
		setupCommonMocks();
		vi.spyOn(crypto, "randomUUID").mockReturnValue(
			"11111111-1111-4111-8111-111111111111"
		);
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/docker");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("should upload an empty container list when explicitly configured", async () => {
		writeWranglerConfig({ containers: [] });
		mockUploadWorkerRequest({
			expectedContainers: [],
			useOldUploadApi: true,
		});

		await runWrangler("deploy index.js");
	});

	it.for([
		{ bindingName: "USER_IMAGES", containers: [] },
		{ bindingName: "USER_IMAGES", containers: undefined },
	])(
		"keeps variables without generating Container image bindings: %j",
		async ({ bindingName, containers }) => {
			writeWranglerConfig({ containers, keep_vars: true });
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/scripts/:scriptName/settings",
					() => {
						return HttpResponse.json(
							createFetchResult({
								bindings: [
									{ name: bindingName, type: "json", json: { OldClass: {} } },
								],
							})
						);
					}
				)
			);
			mockUploadWorkerRequest({
				expectedContainers: containers,
				keepVars: true,
				useOldUploadApi: containers !== undefined,
				expectedBindings: [],
			});
			await runWrangler("deploy index.js");
		}
	);
	it("reports a deployed Worker and recovery instructions after application creation fails", async ({
		expect,
	}) => {
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
				},
			],
		});
		mockGetVersion("Galaxy-Class");
		mockUploadWorkerRequest({
			useOldUploadApi: true,
			expectedContainers: [
				{
					name: "test-name-exampledurableobject",
					class_name: "ExampleDurableObject",
				},
			],
		});
		let applicationRequests = 0;
		msw.use(
			http.post("*/applications", () => {
				applicationRequests++;
				return HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "application failed" },
					]),
					{ status: 400 }
				);
			})
		);
		await expect(runWrangler("deploy index.js")).rejects.toThrow(
			"The Worker version was deployed, but its Durable Object-managed Container application settings were not fully applied. Re-run the same `wrangler deploy` command"
		);
		expect(applicationRequests).toBe(1);
		expect(std.out).toContain("Uploaded test-name");
	});
	it.for(["deploy", "versions upload"])(
		"rejects unknown-storage legacy classes before %s uploads",
		async (command, { expect }) => {
			writeWranglerConfig({
				durable_objects: DEFAULT_DURABLE_OBJECTS.durable_objects,
				containers: [
					{
						class_name: "ExampleDurableObject",
						scheduling_policy: "durable_object",
					},
				],
			});
			let uploads = 0;
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/durable_objects/namespaces",
					() =>
						HttpResponse.json(
							createFetchResult([
								{
									id: "legacy",
									name: "legacy",
									class: "ExampleDurableObject",
									script: "test-name",
									use_sqlite: false,
								},
							])
						)
				),
				http.put("*/accounts/:accountId/workers/scripts/:scriptName", () => {
					uploads++;
					return HttpResponse.json(createFetchResult({}));
				}),
				http.post(
					"*/accounts/:accountId/workers/scripts/:scriptName/versions",
					() => {
						uploads++;
						return HttpResponse.json(createFetchResult({}));
					}
				)
			);
			await expect(runWrangler(`${command} index.js`)).rejects.toThrow(
				"legacy KV storage backend"
			);
			expect(uploads).toBe(0);
		}
	);
	it("should fail early if no docker is detected when deploying a container from a dockerfile", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/bad-docker-path");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});

		fs.writeFileSync("./Dockerfile", "FROM scratch");

		let errorMessage = "";
		try {
			await runWrangler("deploy index.js");
		} catch (e) {
			errorMessage = (e as Error).message;
		}
		expect(errorMessage).not.toBe("");
		expect(errorMessage).toContain(
			"The Docker CLI is needed to build the configured image before deploying but could not be launched."
		);
		expect(errorMessage).toContain(
			"If Docker is not installed, download it from https://docs.docker.com/get-started/get-docker/"
		);
		expect(errorMessage).toContain(
			"Other container tooling that is compatible with the Docker CLI and engine may work, but is not yet guaranteed to do so."
		);
		expect(errorMessage).toContain(
			"you can still deploy your Worker by passing --containers-rollout=none"
		);
	});
	it("should fail early if the account id doesn't match the account id in the image uri", async ({
		expect,
	}) => {
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					name: "my-container",
					class_name: "ExampleDurableObject",
					image:
						"registry.cloudflare.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/hello:world",
				},
			],
		});
		await expect(runWrangler("deploy index.js")).rejects
			.toThrowErrorMatchingInlineSnapshot(`
			[Error: Image "registry.cloudflare.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/hello:world" does not belong to your account
			Image appears to belong to account: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
			Current account: "some-account-id"]
		`);
	});
	it.for(["registry", "dockerfile"] as const)(
		"deploys a managed %s image without scheduler lookups or rollouts",
		async (source, { expect }) => {
			const namespaceId = "14758f1afd44c09b7992073ccf00b43d";
			const containerName = "test-name-exampledurableobject-tools";
			const digest = `sha256:${"b".repeat(64)}`;
			const image = `${getCloudflareContainerRegistry()}/some-account-id/${containerName}@${digest}`;
			const configPath = "./config/wrangler.jsonc";
			const dockerfile = "FROM scratch\nARG GREETING\nARG EMPTY";
			const buildVars = { GREETING: "hello world", EMPTY: "" };
			fs.mkdirSync("./config/docker", { recursive: true });
			fs.mkdirSync("./context");
			fs.writeFileSync("./config/docker/Dockerfile", dockerfile);
			const imageConfig =
				source === "registry"
					? { image }
					: {
							dockerfile: "./docker/Dockerfile",
							build_context: "../context",
							build_vars: buildVars,
						};
			mockGetVersion("Galaxy-Class", [
				{
					...defaultDOBinding,
					namespace_id: namespaceId,
				},
			]);
			writeWranglerConfig(
				{
					...DEFAULT_DURABLE_OBJECTS,
					containers: [
						{
							class_name: "ExampleDurableObject",
							scheduling_policy: "durable_object",
							images: {
								tools: imageConfig,
							},
						},
					],
				},
				configPath
			);
			mockUploadWorkerRequest({
				wranglerConfigPath: configPath,
				expectedBindings: [
					{
						class_name: "ExampleDurableObject",
						name: "EXAMPLE_DO_BINDING",
						type: "durable_object_namespace",
					},
				],
				expectedContainers: [
					{
						name: "test-name-exampledurableobject",
						class_name: "ExampleDurableObject",
						images: { tools: image },
					},
				],
				expectedExports: undefined,
				useOldUploadApi: true,
			});

			const applicationRequests: unknown[] = [];
			const preparationRequests: string[] = [];
			let listRequests = 0;
			let modifyRequests = 0;
			let rolloutRequests = 0;
			msw.use(
				http.post("*/image-preparations", async ({ request }) => {
					const body = (await request.json()) as { image: string };
					preparationRequests.push(body.image);
					return HttpResponse.json(
						createFetchResult({
							image: body.image,
							status: ContainerImagePreparationStatus.READY,
						})
					);
				}),
				http.get("*/applications", () => {
					listRequests++;
					return HttpResponse.json(createFetchResult([]));
				}),
				http.patch("*/applications/:applicationId", () => {
					modifyRequests++;
					return HttpResponse.json(createFetchResult({}));
				}),
				http.post("*/applications/:applicationId/rollouts", () => {
					rolloutRequests++;
					return HttpResponse.json(createFetchResult({}));
				}),
				http.post("*/applications", async ({ request }) => {
					const body = await request.json();
					applicationRequests.push(body);
					return HttpResponse.json(createFetchResult(body));
				})
			);

			const timestamp = Date.now();
			const now = vi.spyOn(Date, "now").mockReturnValue(timestamp);
			if (source === "dockerfile") {
				const tag = `wrangler-${timestamp.toString(36)}`;
				vi.mocked(spawn)
					.mockReset()
					.mockImplementationOnce(mockDockerInfo(expect))
					.mockImplementationOnce(
						mockDockerBuild(
							expect,
							containerName,
							tag,
							dockerfile,
							path.resolve("./context"),
							buildVars
						)
					)
					.mockImplementationOnce(
						mockDockerImageInspectDigestsForImage(
							expect,
							`${containerName}:${tag}`,
							image
						)
					)
					.mockImplementationOnce(
						mockDockerImageInspectSize(expect, containerName, tag)
					)
					.mockImplementationOnce(mockDockerLogin(expect, "mockpassword"))
					.mockImplementationOnce(
						mockDockerImageDelete(expect, containerName, tag)
					);
				vi.mocked(execFileSync).mockReturnValue(
					JSON.stringify({ Descriptor: { digest } })
				);
				mockGenerateImageRegistryCredentials(expect);
			}
			try {
				await runWrangler(`deploy index.js --config ${configPath}`);
			} finally {
				now.mockRestore();
			}

			expect(preparationRequests).toEqual([image]);
			expect(applicationRequests).toEqual([
				expectedDurableObjectApplicationRequest(
					"test-name-exampledurableobject",
					namespaceId
				),
			]);
			expect(listRequests).toBe(0);
			expect(modifyRequests).toBe(0);
			expect(rolloutRequests).toBe(0);
			expect(spawn).toHaveBeenCalledTimes(source === "dockerfile" ? 6 : 0);
		}
	);
	it("creates an application once and patches changed settings on repeat deployments", async ({
		expect,
	}) => {
		const namespaceId = "14758f1afd44c09b7992073ccf00b43d";
		const config = {
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					name: "managed-app",
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
					observability: { enabled: true },
				},
			],
		} satisfies RawConfig;
		mockGetVersion("Galaxy-Class", [
			{
				...defaultDOBinding,
				namespace_id: namespaceId,
			},
		]);

		mockUploadWorkerRequest({
			expectedContainers: [
				{ name: "managed-app", class_name: "ExampleDurableObject" },
			],
			useOldUploadApi: true,
		});

		const applicationRequests: unknown[] = [];
		const patchRequests: unknown[] = [];
		let storedApplication: Record<string, unknown> | undefined;
		msw.use(
			http.get("*/applications/:id", () =>
				storedApplication
					? HttpResponse.json(createFetchResult(storedApplication))
					: HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 1000, message: "Application not found" },
							]),
							{ status: 404 }
						)
			),
			http.post("*/applications", async ({ request }) => {
				const body = (await request.json()) as Record<string, unknown>;
				applicationRequests.push(body);
				storedApplication = { id: namespaceId, ...body };
				return HttpResponse.json(createFetchResult(storedApplication));
			}),
			http.patch("*/applications/:id", async ({ request }) => {
				const body = (await request.json()) as Record<string, unknown>;
				patchRequests.push(body);
				storedApplication = { ...storedApplication, ...body };
				return HttpResponse.json(createFetchResult(storedApplication));
			})
		);

		writeWranglerConfig(config);
		await runWrangler("deploy index.js");
		// Reuse one-shot Worker API fixtures without resetting application state.
		msw.restoreHandlers();
		await runWrangler("deploy index.js");
		writeWranglerConfig({
			...config,
			containers: config.containers.map((container) => ({
				...container,
				observability: { enabled: false },
			})),
		});
		msw.restoreHandlers();
		await runWrangler("deploy index.js");

		expect(applicationRequests).toEqual([
			{
				...expectedDurableObjectApplicationRequest("managed-app", namespaceId),
				observability: { logs: { enabled: true } },
			},
		]);
		expect(patchRequests).toEqual([
			{ observability: { logs: { enabled: false } } },
		]);
	});
	it("should preserve Durable Object-managed container images when --containers-rollout=none", async ({
		expect,
	}) => {
		const configuredImage =
			"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
		const deployedImage =
			"registry.cloudflare.com/some-account-id/tools@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
		mockGetVersion(
			"test-name:version:0",
			[
				defaultDOBinding,
				{
					name: "USER_IMAGES",
					type: "json",
					json: {
						ExampleDurableObject: { tools: deployedImage },
					},
				},
			],
			[
				{
					name: "test-name-exampledurableobject",
					class_name: "ExampleDurableObject",
					images: { tools: deployedImage },
				},
			]
		);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
					images: {
						tools: { image: configuredImage },
					},
					observability: { enabled: false },
					unsafe: { configuration: { experimental_flags: [] } },
				},
			],
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{
					name: "test-name-exampledurableobject",
					class_name: "ExampleDurableObject",
					images: { tools: deployedImage },
				},
			],
			useOldUploadApi: true,
		});

		let preparationRequests = 0;
		let applicationRequests = 0;
		msw.use(
			http.patch("*/applications/:id", () => {
				applicationRequests++;
				return HttpResponse.json(createFetchResult({}));
			}),
			http.post("*/image-preparations", () => {
				preparationRequests++;
				return HttpResponse.json(createFetchResult({}));
			}),
			http.post("*/applications", () => {
				applicationRequests++;
				return HttpResponse.json(createFetchResult({}));
			})
		);

		await runWrangler("deploy index.js --containers-rollout=none");

		expect(preparationRequests).toBe(0);
		expect(applicationRequests).toBe(0);
		expect(spawn).not.toHaveBeenCalled();
	});
	it.for([
		{ configuration: "empty", keepVars: false },
		{ configuration: "omitted", keepVars: false },
		{ configuration: "empty", keepVars: true },
		{ configuration: "omitted", keepVars: true },
	])(
		"should preserve deployed managed containers with local configuration %j and rollout is disabled",
		async ({ configuration, keepVars }, { expect }) => {
			const deployedImage =
				"registry.cloudflare.com/some-account-id/tools@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
			mockGetVersion(
				"test-name:version:0",
				[
					defaultDOBinding,
					{
						name: "USER_IMAGES",
						type: "json",
						json: {
							ExampleDurableObject: { tools: deployedImage },
						},
					},
				],
				[
					{
						name: "test-name-exampledurableobject",
						class_name: "ExampleDurableObject",
						images: { tools: deployedImage },
					},
				]
			);
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				keep_vars: keepVars,
				...(configuration === "empty" ? { containers: [] } : {}),
			});
			mockUploadWorkerRequest({
				keepVars,
				expectedBindings: [
					{
						class_name: "ExampleDurableObject",
						name: "EXAMPLE_DO_BINDING",
						type: "durable_object_namespace",
					},
				],
				expectedContainers: [
					{
						name: "test-name-exampledurableobject",
						class_name: "ExampleDurableObject",
						images: { tools: deployedImage },
					},
				],
				useOldUploadApi: true,
			});

			let preparationRequests = 0;
			let applicationRequests = 0;
			msw.use(
				http.post("*/image-preparations", () => {
					preparationRequests++;
					return HttpResponse.json(createFetchResult({}));
				}),
				http.post("*/applications", () => {
					applicationRequests++;
					return HttpResponse.json(createFetchResult({}));
				})
			);

			await runWrangler("deploy index.js --containers-rollout=none");

			expect(preparationRequests).toBe(0);
			expect(applicationRequests).toBe(0);
			expect(spawn).not.toHaveBeenCalled();
		}
	);
	it.for([undefined, []])(
		"preserves deployed containers %j instead of adding local managed entries when rollout is disabled",
		async (containers, { expect }) => {
			mockGetVersion("test-name:version:0", [defaultDOBinding], containers);
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						class_name: "ExampleDurableObject",
						scheduling_policy: "durable_object",
						images: { app: { dockerfile: "./Dockerfile" } },
					},
				],
			});
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						class_name: "ExampleDurableObject",
						name: "EXAMPLE_DO_BINDING",
						type: "durable_object_namespace",
					},
				],
				expectedContainers: containers,
				useOldUploadApi: true,
			});
			await runWrangler("deploy index.js --containers-rollout=none");
			expect(spawn).not.toHaveBeenCalled();
		}
	);
	it.for([
		{ missing: true, emptyConfig: false },
		{ missing: true, emptyConfig: true },
		{ missing: false, emptyConfig: false },
		{ missing: false, emptyConfig: true },
	])(
		"rejects rollout skip before upload without deployed versions: %j",
		async ({ missing, emptyConfig }, { expect }) => {
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				...(emptyConfig ? { containers: [] } : {}),
			});
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/scripts/:scriptName/deployments",
					() =>
						HttpResponse.json(
							createFetchResult({
								deployments: missing ? [] : [{ versions: [] }],
							})
						)
				)
			);
			const mutations: string[] = [];
			msw.use(
				http.all("*", ({ request }) => {
					if (request.method !== "GET") {
						mutations.push(request.url);
						return HttpResponse.json(createFetchResult({}));
					}
				})
			);

			await expect(
				runWrangler("deploy index.js --containers-rollout=none")
			).rejects.toThrow("deployed Container metadata could not be recovered");
			expect(mutations).toEqual([]);
			expect(spawn).not.toHaveBeenCalled();
		}
	);

	it("allows rollout skip for a first deployment without inheriting an image binding", async ({
		expect,
	}) => {
		mockServiceScriptData({});
		mockSubDomainRequest("test-sub-domain", true, false);
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/deployments",
				() => HttpResponse.json(createFetchResult({ deployments: [] }))
			)
		);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					name: "managed-app",
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
					images: { app: { dockerfile: "./Dockerfile" } },
				},
			],
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{ name: "managed-app", class_name: "ExampleDurableObject" },
			],
			useOldUploadApi: true,
		});
		await runWrangler("deploy index.js --containers-rollout=none");
		expect(spawn).not.toHaveBeenCalled();
	});

	it("preserves Container metadata without images or inherited image bindings", async () => {
		const containers = [
			{ name: "managed-app", class_name: "ExampleDurableObject" },
		];
		mockGetVersion(
			"test-name:version:0",
			[
				defaultDOBinding,
				{
					name: "USER_IMAGES",
					type: "json",
					json: { ExampleDurableObject: {} },
				},
			],
			containers
		);
		writeWranglerConfig({ ...DEFAULT_DURABLE_OBJECTS });
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					name: "EXAMPLE_DO_BINDING",
					class_name: "ExampleDurableObject",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: containers,
			useOldUploadApi: true,
		});
		await runWrangler("deploy index.js --containers-rollout=none");
	});

	it("should preserve mixed scheduler and Durable Object-managed metadata when --containers-rollout=none", async ({
		expect,
	}) => {
		const configuredImage =
			"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
		const deployedImage =
			"registry.cloudflare.com/some-account-id/tools@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
		mockGetVersion(
			"test-name:version:0",
			[
				{
					name: "USER_IMAGES",
					type: "json",
					json: {
						ManagedDurableObject: { tools: deployedImage },
					},
				},
			],
			[
				{
					name: "scheduler-app",
					class_name: "SchedulerDurableObject",
				},
				{
					name: "managed-app",
					class_name: "ManagedDurableObject",
					images: { tools: deployedImage },
				},
			]
		);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		fs.writeFileSync(
			"index.js",
			`export class SchedulerDurableObject {}; export class ManagedDurableObject {}; export default{};`
		);
		writeWranglerConfig({
			durable_objects: {
				bindings: [
					{
						name: "SCHEDULER",
						class_name: "SchedulerDurableObject",
					},
					{
						name: "MANAGED",
						class_name: "ManagedDurableObject",
					},
				],
			},
			migrations: [
				{
					tag: "v1",
					new_sqlite_classes: [
						"SchedulerDurableObject",
						"ManagedDurableObject",
					],
				},
			],
			containers: [
				{
					name: "scheduler-app",
					class_name: "SchedulerDurableObject",
					scheduling_policy: "default",
					image: "./Dockerfile",
				},
				{
					name: "managed-app",
					class_name: "ManagedDurableObject",
					scheduling_policy: "durable_object",
					images: {
						tools: { image: configuredImage },
					},
				},
			],
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "SchedulerDurableObject",
					name: "SCHEDULER",
					type: "durable_object_namespace",
				},
				{
					class_name: "ManagedDurableObject",
					name: "MANAGED",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{
					name: "scheduler-app",
					class_name: "SchedulerDurableObject",
				},
				{
					name: "managed-app",
					class_name: "ManagedDurableObject",
					images: { tools: deployedImage },
				},
			],
			useOldUploadApi: true,
		});

		let preparationRequests = 0;
		let applicationRequests = 0;
		msw.use(
			http.post("*/image-preparations", () => {
				preparationRequests++;
				return HttpResponse.json(createFetchResult({}));
			}),
			http.post("*/applications", () => {
				applicationRequests++;
				return HttpResponse.json(createFetchResult({}));
			})
		);

		await runWrangler("deploy index.js --containers-rollout=none");

		expect(preparationRequests).toBe(0);
		expect(applicationRequests).toBe(0);
		expect(spawn).not.toHaveBeenCalled();
	});
	it("should reject legacy-storage Durable Object-managed containers before upload", async ({
		expect,
	}) => {
		writeWranglerConfig({
			durable_objects: {
				bindings: [
					{
						name: "EXAMPLE_DO_BINDING",
						class_name: "ExampleDurableObject",
					},
				],
			},
			migrations: [{ tag: "v1", new_classes: ["ExampleDurableObject"] }],
			containers: [
				{
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
				},
			],
		});

		let preparationRequests = 0;
		let uploadRequests = 0;
		msw.use(
			http.post("*/image-preparations", () => {
				preparationRequests++;
				return HttpResponse.json(createFetchResult({}));
			}),
			http.put("*/accounts/:accountId/workers/scripts/:scriptName", () => {
				uploadRequests++;
				return HttpResponse.json(createFetchResult({}));
			})
		);

		await expect(runWrangler("deploy index.js")).rejects.toThrow(
			"Durable Object-managed Containers require SQLite-backed Durable Objects."
		);
		expect(preparationRequests).toBe(0);
		expect(uploadRequests).toBe(0);
	});
	it.for([
		{
			name: "API Gateway missing permission (code 10000)",
			errors: [{ code: 10000, message: "Authentication error" }],
			isAuthError: true,
			expected:
				'Failed to prepare container image: authentication or authorization failed (Authentication error [code: 10000]). Ensure your credentials or API token have the "Workers Containers Write" permission.',
		},
		{
			name: "Coordinator missing capability",
			errors: [
				{
					code: 1000,
					message: JSON.stringify({
						error: "account is not enabled for container image preparation",
					}),
				},
			],
			isAuthError: false,
			expected:
				"Failed to prepare container image (HTTP 403): account is not enabled for container image preparation [code: 1000]",
		},
		{
			name: "Coordinator new_runtime_enabled disabled",
			errors: [
				{
					code: 1000,
					message: JSON.stringify({
						error: "new_runtime_enabled is not enabled for this account",
					}),
				},
			],
			isAuthError: false,
			expected:
				"Failed to prepare container image (HTTP 403): new_runtime_enabled is not enabled for this account [code: 1000]",
		},
		{
			name: "Coordinator cross-account image",
			errors: [
				{
					code: 1000,
					message: JSON.stringify({
						error: "only the image owner can prepare a container image",
					}),
				},
			],
			isAuthError: false,
			expected:
				"Failed to prepare container image (HTTP 403): only the image owner can prepare a container image [code: 1000]",
		},
	])(
		"should distinguish 403 image preparation failures: $name",
		async ({ errors, isAuthError, expected }, { expect }) => {
			const image =
				"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						class_name: "ExampleDurableObject",
						scheduling_policy: "durable_object",
						images: {
							tools: { image },
						},
					},
				],
			});

			let uploadRequests = 0;
			let verifyTokenRequests = 0;
			msw.use(...mswSuccessOauthHandlers, ...mswSuccessUserHandlers);
			msw.use(
				http.post("*/image-preparations", () =>
					HttpResponse.json(createFetchResult(null, false, errors), {
						status: 403,
					})
				),
				http.get("*/user/tokens/verify", () => {
					verifyTokenRequests++;
					return HttpResponse.json(createFetchResult([]));
				}),
				http.put("*/accounts/:accountId/workers/scripts/:scriptName", () => {
					uploadRequests++;
					return HttpResponse.json(createFetchResult({}));
				})
			);

			await expect(runWrangler("deploy index.js")).rejects.toThrow(expected);
			expect(uploadRequests).toBe(0);
			expect(std.err).toContain(expected);
			if (isAuthError) {
				expect(verifyTokenRequests).toBe(1);
				expect(std.out).toContain("custom API token");
			} else {
				expect(verifyTokenRequests).toBe(0);
				expect(std.out).not.toContain("custom API token");
			}
		}
	);
	it("preserves image preparation auth error when whoami account lookup is also denied", async ({
		expect,
	}) => {
		const image =
			"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
					images: {
						tools: { image },
					},
				},
			],
		});

		const expected =
			'Failed to prepare container image: authentication or authorization failed (Authentication error [code: 10000]). Ensure your credentials or API token have the "Workers Containers Write" permission.';

		let accountsRequests = 0;
		msw.use(...mswSuccessOauthHandlers, ...mswSuccessUserHandlers);
		msw.use(
			http.post("*/image-preparations", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				)
			),
			http.get("*/user/tokens/verify", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.get("*/accounts", () => {
				accountsRequests++;
				return HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				);
			})
		);

		const outputFilePath = "command-output.json";
		vi.stubEnv("WRANGLER_OUTPUT_FILE_DIRECTORY", "");
		vi.stubEnv("WRANGLER_OUTPUT_FILE_PATH", outputFilePath);
		clearOutputFilePath();
		try {
			await expect(runWrangler("deploy index.js")).rejects.toThrow(expected);
			expect(accountsRequests).toBe(1);

			const entries = fs
				.readFileSync(outputFilePath, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as { type: string; message?: string });
			expect(entries).toContainEqual(
				expect.objectContaining({
					type: "command-failed",
					message: expected,
				})
			);
			expect(std.err).toContain(expected);
			expect(std.err).not.toContain("/accounts");
		} finally {
			clearOutputFilePath();
		}
	});
	it("should deploy scheduler-backed and Durable Object-managed containers together", async ({
		expect,
	}) => {
		const namespaceId = "14758f1afd44c09b7992073ccf00b43d";
		const image =
			"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
		const durableObjectBinding = {
			type: "durable_object_namespace",
			namespace_id: namespaceId,
			class_name: "ManagedDurableObject",
		};
		mockGetVersion("Galaxy-Class", [defaultDOBinding, durableObjectBinding]);
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export class ManagedDurableObject {}; export default{};`
		);
		writeWranglerConfig({
			durable_objects: {
				bindings: [
					{
						name: "SCHEDULED",
						class_name: "ExampleDurableObject",
					},
					{
						name: "MANAGED",
						class_name: "ManagedDurableObject",
					},
				],
			},
			migrations: [
				{
					tag: "v1",
					new_sqlite_classes: ["ExampleDurableObject", "ManagedDurableObject"],
				},
			],
			containers: [
				{
					name: "scheduler-app",
					class_name: "ExampleDurableObject",
					image: "registry.cloudflare.com/hello:world",
					scheduling_policy: "default",
				},
				{
					name: "managed-app",
					class_name: "ManagedDurableObject",
					scheduling_policy: "durable_object",
					images: {
						tools: { image },
					},
				},
			],
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "SCHEDULED",
					type: "durable_object_namespace",
				},
				{
					class_name: "ManagedDurableObject",
					name: "MANAGED",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{
					name: "scheduler-app",
					class_name: "ExampleDurableObject",
				},
				{
					name: "managed-app",
					class_name: "ManagedDurableObject",
					images: { tools: image },
				},
			],
			expectedExports: undefined,
			useOldUploadApi: true,
		});

		const applicationRequests: unknown[] = [];
		const preparationRequests: string[] = [];
		msw.use(
			http.post("*/image-preparations", async ({ request }) => {
				const body = (await request.json()) as { image: string };
				preparationRequests.push(body.image);
				return HttpResponse.json(
					createFetchResult({
						image: body.image,
						status: ContainerImagePreparationStatus.READY,
					})
				);
			}),
			http.get("*/applications", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.post("*/applications", async ({ request }) => {
				const body = await request.json();
				applicationRequests.push(body);
				return HttpResponse.json(createFetchResult(body));
			})
		);

		await runWrangler("deploy index.js");

		expect(preparationRequests).toEqual([image]);
		expect(applicationRequests).toHaveLength(2);
		expect(applicationRequests[0]).toMatchObject({
			name: "scheduler-app",
			scheduling_policy: SchedulingPolicy.DEFAULT,
			durable_objects: { namespace_id: "1" },
		});
		expect(applicationRequests[1]).toEqual(
			expectedDurableObjectApplicationRequest("managed-app", namespaceId)
		);
		expect(spawn).not.toHaveBeenCalled();
	});
	it("should be able to deploy a new container from a dockerfile", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		mockGetApplications([]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			configuration: {
				image:
					getCloudflareContainerRegistry() +
					"/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
			durable_objects: {
				// uses namespace_id when the DO is a binding
				namespace_id: "1",
			},
		});

		await runWrangler("deploy index.js");

		expect(vi.mocked(spawn).mock.lastCall?.[1]).toEqual([
			"image",
			"rm",
			`my-container:${TEST_CONTAINER_BUILD_TAG}`,
		]);

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Building image my-container:wrangler-11111111-1111-4111-8111-111111111111
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (<cwd>/Dockerfile)

			Uploaded test-name (TIMINGS)
			Image does not exist remotely, pushing: registry.cloudflare.com/some-account-id/my-container:Galaxy
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
			│   instance_type = "lite"
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it.for([
		{ jurisdiction: "eu" as const, registry: "eu.registry.cloudflare.com" },
		{
			jurisdiction: "fedramp" as const,
			registry: "frm.registry.cloudflare.com",
		},
		{ jurisdiction: "us" as const, registry: "us.registry.cloudflare.com" },
	])(
		"pushes a Dockerfile image to $registry for constraints.jurisdiction $jurisdiction",
		async ({ jurisdiction, registry }, { expect }) => {
			mockGetVersion("Galaxy-Class");
			setupDockerMocks(
				expect,
				"my-container",
				"Galaxy",
				undefined,
				undefined,
				registry
			);
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_DOCKERFILE,
						constraints: { jurisdiction },
					},
				],
			});
			mockGetApplications([]);
			fs.writeFileSync("./Dockerfile", "FROM scratch");
			mockGenerateImageRegistryCredentials(expect, registry);
			mockCreateApplication(expect, {
				name: "my-container",
				configuration: {
					image: `${registry}/some-account-id/my-container@sha256:${"a".repeat(64)}`,
				},
			});

			await runWrangler("deploy index.js");

			expect(std.out).toContain(
				`Image does not exist remotely, pushing: ${registry}/some-account-id/my-container:Galaxy`
			);
			expect(std.err).toMatchInlineSnapshot(`""`);
		}
	);

	it("cleans up built container images when Worker upload fails", async ({
		expect,
	}) => {
		vi.mocked(spawn)
			.mockReset()
			.mockImplementationOnce(mockDockerInfo(expect))
			.mockImplementationOnce(
				mockDockerBuild(
					expect,
					"my-container",
					TEST_CONTAINER_BUILD_TAG,
					"FROM scratch",
					process.cwd()
				)
			)
			.mockImplementationOnce(
				mockDockerImageDelete(expect, "my-container", TEST_CONTAINER_BUILD_TAG)
			);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		msw.use(
			http.put("*/accounts/:accountId/workers/scripts/:scriptName", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "Upload failed" },
					]),
					{ status: 500 }
				)
			)
		);

		await expect(runWrangler("deploy index.js")).rejects.toThrow(
			"A request to the Cloudflare API"
		);

		expectDockerSpawnWith([
			"image",
			"rm",
			`my-container:${TEST_CONTAINER_BUILD_TAG}`,
		]);
	});
	it("should be able to deploy a snapshot-enabled container from a dockerfile", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_DOCKERFILE,
					unsafe: {
						configuration: {
							experimental_flags: ["experimental_enable_snapshots"],
						},
					},
				},
			],
		});
		mockGetApplications([]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);

		mockCreateApplication(expect, {
			name: "my-container",
			configuration: {
				experimental_flags: ["experimental_enable_snapshots"],
				image:
					getCloudflareContainerRegistry() +
					"/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
		});

		await runWrangler("deploy index.js");
	});
	it("should retry when the uploaded Worker version is not immediately available", async ({
		expect,
	}) => {
		mockGetVersionNotFoundOnce("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		mockGetApplications([]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);

		mockCreateApplication(expect, {
			name: "my-container",
			configuration: {
				image:
					getCloudflareContainerRegistry() +
					"/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
		});

		await runWrangler("deploy index.js");
	});
	it("should be able to deploy a new container from an image uri", async ({
		expect,
	}) => {
		// note no docker commands have been mocked here!
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					rollout_active_grace_period: 600,
					constraints: {
						regions: ["ENAM", "WNAM"],
						jurisdiction: "fedramp",
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			rollout_active_grace_period: 600,
		});

		await runWrangler("deploy index.js");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (registry.cloudflare.com/hello:world)

			Uploaded test-name (TIMINGS)
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 600
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│   instance_type = "lite"
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│   regions = [ "ENAM", "WNAM" ]
			│   jurisdiction = "fedramp"
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it("should be able to deploy a new container with custom instance limits", async ({
		expect,
	}) => {
		// this test checks the deprecated path for setting custom instance limits
		// note no docker commands have been mocked here!
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					configuration: {
						vcpu: 1,
						memory_mib: 1000,
						disk: { size_mb: 2000 },
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				disk: {
					size_mb: 2000,
				},
				vcpu: 1,
				memory_mib: 1000,
			},
		});

		await runWrangler("deploy index.js");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (registry.cloudflare.com/hello:world)

			Uploaded test-name (TIMINGS)
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mProcessing wrangler.toml configuration:[0m

			    - "containers.configuration" is deprecated. Use top level "containers" fields instead.
			  "configuration.image" should be "image", limits should be set via "instance_type".


			[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│   memory_mib = 1000
			│   vcpu = 1
			│
			│   [containers.configuration.disk]
			│   size_mb = 2000
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it("should be able to deploy a new container with custom instance limits (instance_type)", async ({
		expect,
	}) => {
		// tests the preferred method for setting custom instance limits
		// note no docker commands have been mocked here!
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					instance_type: {
						vcpu: 1,
						memory_mib: 1000,
						disk_mb: 2000,
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				disk: {
					size_mb: 2000,
				},
				vcpu: 1,
				memory_mib: 1000,
			},
		});

		await runWrangler("deploy index.js");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (registry.cloudflare.com/hello:world)

			Uploaded test-name (TIMINGS)
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);
		// Only the legacy scheduling deprecation warning should show up on this run.
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│   memory_mib = 1000
			│   vcpu = 1
			│
			│   [containers.configuration.disk]
			│   size_mb = 2000
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it("should resolve the docker build context path based on the dockerfile location, if image_build_context is not provided", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/docker");
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		mockContainersAccount();

		writeWranglerConfig(
			{
				main: "./worker/index.js",
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						name: "my-container",
						max_instances: 10,
						class_name: "ExampleDurableObject",
						image: "../Dockerfile",
					},
				],
			},
			"src/wrangler.json"
		);

		fs.writeFileSync("Dockerfile", "FROM scratch");
		fs.mkdirSync("src/worker", { recursive: true });
		fs.writeFileSync(
			"src/worker/index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		mockGetApplications([]);

		mockGenerateImageRegistryCredentials(expect);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			configuration: {
				image:
					getCloudflareContainerRegistry() +
					"/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
		});

		await runWrangler("deploy --cwd src");

		// we filter stdout normally to replace cwd since that is temporary
		// however in this case since we pass a cwd to wrangler, the cwd wrangler runs in
		// is different from the cwd for the test so our normal matching doesn't work
		const wranglerCWD = process.cwd().split(path.sep);
		wranglerCWD.splice(-1, 1);
		expect(std.out.replace(wranglerCWD.join("/"), "<test-cwd>"))
			.toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Building image my-container:wrangler-11111111-1111-4111-8111-111111111111
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                            Resource
				env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

				The following containers are available:
				- my-container (<test-cwd>/Dockerfile)

				Uploaded test-name (TIMINGS)
				Image does not exist remotely, pushing: registry.cloudflare.com/some-account-id/my-container:Galaxy
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
	});

	it("should resolve dockerfile path relative to wrangler config path", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy", "FROM alpine");

		fs.mkdirSync("nested/src", { recursive: true });
		fs.writeFileSync("Dockerfile", "FROM alpine");
		fs.writeFileSync(
			"nested/src/index.js",
			`export class ExampleDurableObject {}; export default{};`
		);

		writeWranglerConfig(
			{
				main: "./src/index.js",
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						name: "my-container",
						max_instances: 10,
						class_name: "ExampleDurableObject",
						image: "../Dockerfile",
					},
				],
			},
			"nested/wrangler.json"
		);

		mockGetApplications([]);
		mockGenerateImageRegistryCredentials(expect);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			configuration: {
				image:
					getCloudflareContainerRegistry() +
					"/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
		});

		await runWrangler("deploy -c nested/wrangler.json");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Building image my-container:wrangler-11111111-1111-4111-8111-111111111111
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (<cwd>/Dockerfile)

			Uploaded test-name (TIMINGS)
			Image does not exist remotely, pushing: registry.cloudflare.com/some-account-id/my-container:Galaxy
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
	});

	it("should be able to redeploy an existing application ", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_DOCKERFILE,
					rollout_active_grace_period: 600,
				},
			],
		});
		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 2,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				configuration: {
					image: "registry.cloudflare.com/some-account-id/my-container:old",
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
				rollout_active_grace_period: 500,
			},
		]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);
		mockModifyApplication(expect, {
			configuration: {
				image:
					"registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
			max_instances: 10,
			rollout_active_grace_period: 600,
		});
		mockCreateApplicationRollout(expect, {
			description: "Progressive update",
			strategy: "rolling",
			kind: "full_auto",
		});
		await runWrangler("deploy index.js");

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ EDIT my-container
			│
			│   [[containers]]
			│ - max_instances = 2
			│ + max_instances = 10
			│   name = "my-container"
			│ - rollout_active_grace_period = 500
			│ + rollout_active_grace_period = 600
			│   scheduling_policy = "default"
			│   [containers.configuration]
			│ - image = "registry.cloudflare.com/some-account-id/my-container:old"
			│ + image = "registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
			│   instance_type = "lite"
			│   [containers.constraints]
			│
			│
			│  SUCCESS  Modified application my-container (Application ID: abc)
			│
			╰ Applied changes

			"
		`);
	});
	it("should be able to redeploy an existing application and create another", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class", [
			{
				type: "durable_object_namespace",
				namespace_id: "1",
				class_name: "ExampleDurableObject",
			},
			{
				type: "durable_object_namespace",
				namespace_id: "2",
				class_name: "DurableObjectClass2",
			},
		]);

		setupDockerMocks(expect, "my-container", "Galaxy");
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					name: "EXAMPLE_DO_BINDING2",
					type: "durable_object_namespace",
					class_name: "DurableObjectClass2",
				},
				{
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
					class_name: "ExampleDurableObject",
				},
			],
			useOldUploadApi: true,
			expectedContainers: [
				{ name: "my-container", class_name: "ExampleDurableObject" },
				{ name: "my-container-app-2", class_name: "DurableObjectClass2" },
			],
		});
		writeWranglerConfig({
			durable_objects: {
				bindings: [
					{
						name: "EXAMPLE_DO_BINDING2",
						class_name: "DurableObjectClass2",
					},

					{
						name: "EXAMPLE_DO_BINDING",
						class_name: "ExampleDurableObject",
					},
				],
			},
			migrations: [
				{
					tag: "v1",
					new_sqlite_classes: ["DurableObjectClass2", "ExampleDurableObject"],
				},
			],
			containers: [
				DEFAULT_CONTAINER_FROM_DOCKERFILE,
				{
					name: "my-container-app-2",
					max_instances: 3,
					class_name: "DurableObjectClass2",
					image: "registry.cloudflare.com/hello:world",
				},
			],
		});
		fs.writeFileSync(
			"index.js",
			`export class DurableObjectClass2 {}; export class ExampleDurableObject {}; export default{};`
		);

		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 2,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 0,
				configuration: {
					image: "registry.cloudflare.com/some-account-id/my-container:old",
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);
		mockModifyApplication(expect, {
			configuration: {
				image:
					"registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			},
			max_instances: 10,
		});
		mockCreateApplication(expect, {
			name: "my-container-app-2",
			max_instances: 3,
			scheduling_policy: SchedulingPolicy.DEFAULT,
		});
		mockCreateApplicationRollout(expect, {
			description: "Progressive update",
			strategy: "rolling",
			kind: "full_auto",
		});
		await runWrangler("deploy index.js");

		expect(std.err).toMatchInlineSnapshot(`""`);

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ EDIT my-container
			│
			│   [[containers]]
			│ - max_instances = 2
			│ + max_instances = 10
			│   name = "my-container"
			│   rollout_active_grace_period = 0
			│   scheduling_policy = "default"
			│   [containers.configuration]
			│ - image = "registry.cloudflare.com/some-account-id/my-container:old"
			│ + image = "registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
			│   instance_type = "lite"
			│   [containers.constraints]
			│
			│
			│  SUCCESS  Modified application my-container (Application ID: abc)
			│
			╰ Applied changes

			╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container-app-2
			│
			│   [[containers]]
			│   name = "my-container-app-2"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 3
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│   instance_type = "lite"
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "2"
			│
			│
			│  SUCCESS  Created application my-container-app-2 (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it("skips an existing application if there are no changes", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		setupDockerMocks(expect, "my-container", "Galaxy");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 10,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 0,
				configuration: {
					image:
						"registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);

		await runWrangler("deploy index.js");

		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ no changes my-container
			│
			╰ No changes to be made

			"
		`);
	});

	it("should error when no scope for containers", async ({ expect }) => {
		// Reset the spy from setupCommonMocks before setting empty scopes
		vi.mocked(user.getScopes).mockReset();
		mockContainersAccount([]);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
		});

		await expect(
			runWrangler("deploy index.js")
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: You need 'containers:write', try logging in again or creating an appropiate API token]`
		);
	});

	describe("rollout_percentage_steps", () => {
		it("should create rollout with *step_percentage* when rollout_step_percentage is a number", async ({
			expect,
		}) => {
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_step_percentage: 50,
					},
				],
			});

			mockGetVersion("Galaxy-Class");

			mockGetApplications([]);

			mockCreateApplication(expect);

			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
				step_percentage: 50,
			});

			fs.writeFileSync(
				"index.js",
				`export class ExampleDurableObject {}; export default{};`
			);
			await runWrangler("deploy index.js");

			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should create rollout with *steps* when rollout_step_percentage is an array of numbers", async ({
			expect,
		}) => {
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_step_percentage: [20, 30, 100],
					},
				],
			});

			mockGetVersion("Galaxy-Class");

			mockGetApplications([
				{
					id: "abc",
					name: "my-container",
					instances: 0,
					max_instances: 2,
					created_at: new Date().toString(),
					version: 1,
					account_id: "1",
					scheduling_policy: SchedulingPolicy.DEFAULT,
					configuration: {
						image: "registry.cloudflare.com/some-account-id/my-container:old",
						disk: {
							size: "2GB",
							size_mb: 2000,
						},
						vcpu: 0.0625,
						memory: "256MB",
						memory_mib: 256,
					},
					constraints: {
						tiers: [1, 2],
					},
					durable_objects: {
						namespace_id: "1",
					},
				},
			]);

			mockModifyApplication(expect);

			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
				steps: [
					{
						step_size: { percentage: 20 },
						description: "Step 1 of 3 - rollout at 20% of instances",
					},
					{
						step_size: { percentage: 30 },
						description: "Step 2 of 3 - rollout at 30% of instances",
					},
					{
						step_size: { percentage: 100 },
						description: "Step 3 of 3 - rollout at 100% of instances",
					},
				],
			});
			await runWrangler("deploy index.js");

			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should override rollout to 100 if deploying with --containers-rollout=immediate ", async ({
			expect,
		}) => {
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_step_percentage: [50, 100],
					},
				],
			});

			mockGetVersion("Galaxy-Class");

			mockGetApplications([]);

			mockCreateApplication(expect);

			// expect to see 100
			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
				step_percentage: 100,
			});

			fs.writeFileSync(
				"index.js",
				`export class ExampleDurableObject {}; export default{};`
			);
			await runWrangler("deploy index.js --containers-rollout=immediate");

			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("deploying with --containers-rollout=rolling should pass through the config value of rollout_step_percentage", async ({
			expect,
		}) => {
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_step_percentage: [50, 100],
					},
				],
			});

			mockGetVersion("Galaxy-Class");

			mockGetApplications([]);

			mockCreateApplication(expect);

			// expect to see 100
			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
				step_percentage: [50, 100],
			});

			fs.writeFileSync(
				"index.js",
				`export class ExampleDurableObject {}; export default{};`
			);
			await runWrangler("deploy index.js --containers-rollout=gradual");

			expect(std.err).toMatchInlineSnapshot(`""`);
		});
	});

	it("should skip Docker check and container deploy when --containers-rollout=none", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/bad-docker-path");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});

		fs.writeFileSync("./Dockerfile", "FROM scratch");

		mockGetApplications([]);
		mockCreateApplication(expect);
		mockGetVersion(
			"test-name:version:0",
			[defaultDOBinding],
			[{ name: "my-container", class_name: "ExampleDurableObject" }]
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{ name: "my-container", class_name: "ExampleDurableObject" },
			],
			useOldUploadApi: true,
		});

		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);

		// Without --containers-rollout=none, this would fail with a Docker error.
		// With the flag, it should skip Docker verification entirely and proceed
		// to deploy the Worker (the deploy itself may fail for unrelated mock reasons,
		// but the key assertion is that no Docker error is thrown).

		await expect(
			runWrangler("deploy index.js --containers-rollout=none")
		).resolves.not.toThrow();
	});

	describe("observability config resolution", () => {
		const sharedGetApplicationResult = {
			id: "abc",
			name: "my-container",
			instances: 0,
			max_instances: 10,
			created_at: new Date().toString(),
			version: 1,
			account_id: "1",
			scheduling_policy: SchedulingPolicy.DEFAULT,
			rollout_active_grace_period: 0,
			configuration: {
				image: "registry.cloudflare.com/hello:world",
				disk: {
					size: "2GB",
					size_mb: 2000,
				},
				vcpu: 0.0625,
				memory: "256MB",
				memory_mib: 256,
			},
			constraints: {
				tiers: [1, 2],
			},
			durable_objects: {
				namespace_id: "1",
			},
		};

		it("uses top-level observability for a new application from container config", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: { enabled: true },
					},
				],
			});

			mockGetApplications([]);
			const rolloutSpy = mockTrackApplicationRollout();

			mockCreateApplication(expect, {
				observability: {
					logs: { enabled: true },
				},
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
				},
			});

			await runWrangler("deploy index.js");

			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ NEW my-container
				│
				│   [[containers]]
				│   name = "my-container"
				│   scheduling_policy = "default"
				│   instances = 0
				│   max_instances = 10
				│   rollout_active_grace_period = 0
				│
				│   [containers.observability.logs]
				│   enabled = true
				│
				│   [containers.configuration]
				│   image = "registry.cloudflare.com/some-account-id/hello:world"
				│   instance_type = "lite"
				│
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│
				│   [containers.durable_objects]
				│   namespace_id = "1"
				│
				│
				│  SUCCESS  Created application my-container (Application ID: undefined)
				│
				╰ Applied changes

				"
			`);
		});

		it("uses top-level observability for a new application from root fallback", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				observability: { enabled: true },
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([]);

			mockCreateApplication(expect, {
				observability: {
					logs: { enabled: true },
				},
			});

			await runWrangler("deploy index.js");

			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ NEW my-container
				│
				│   [[containers]]
				│   name = "my-container"
				│   scheduling_policy = "default"
				│   instances = 0
				│   max_instances = 10
				│   rollout_active_grace_period = 0
				│
				│   [containers.observability.logs]
				│   enabled = true
				│
				│   [containers.configuration]
				│   image = "registry.cloudflare.com/some-account-id/hello:world"
				│   instance_type = "lite"
				│
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│
				│   [containers.durable_objects]
				│   namespace_id = "1"
				│
				│
				│  SUCCESS  Created application my-container (Application ID: undefined)
				│
				╰ Applied changes

				"
			`);
		});

		it("keeps legacy configuration observability enabled for the root enabled shorthand", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				observability: { enabled: true },
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: true,
							},
						},
					},
				},
			]);
			const modifySpy = mockTrackApplicationModification();
			const rolloutSpy = mockTrackApplicationRollout();

			await runWrangler("deploy index.js");

			expect(modifySpy).not.toHaveBeenCalled();
			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ no changes my-container
				│
				╰ No changes to be made

				"
			`);
		});

		it("keeps legacy configuration observability enabled for the root logs shorthand", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				observability: { logs: { enabled: true } },
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: true,
							},
						},
					},
				},
			]);
			const modifySpy = mockTrackApplicationModification();
			const rolloutSpy = mockTrackApplicationRollout();

			await runWrangler("deploy index.js");

			expect(modifySpy).not.toHaveBeenCalled();
			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ no changes my-container
				│
				╰ No changes to be made

				"
			`);
		});

		it("preserves legacy configuration observability when a rollout updates other fields", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				observability: { enabled: true },
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						image: "registry.cloudflare.com/hello:moon",
					},
				],
			});

			const application = {
				...sharedGetApplicationResult,
				configuration: {
					...sharedGetApplicationResult.configuration,
					observability: {
						logs: {
							enabled: true,
						},
					},
				},
			};

			mockGetApplications([application]);

			let rolloutTargetConfiguration: Record<string, unknown> | undefined;

			msw.use(
				http.patch("*/applications/:id", async ({ request }) => {
					const json = (await request.json()) as {
						configuration?: Record<string, unknown>;
					};

					expect(json).toMatchObject({
						configuration: {
							image: "registry.cloudflare.com/some-account-id/hello:moon",
						},
					});
					expect(json.configuration).not.toHaveProperty("observability");

					return HttpResponse.json({
						success: true,
						result: {
							...application,
							configuration: {
								...application.configuration,
								...(json.configuration ?? {}),
							},
						},
					});
				}),
				http.post("*/applications/:id/rollouts", async ({ request }) => {
					const json = (await request.json()) as {
						target_configuration: Record<string, unknown>;
					};

					expect(json.target_configuration).toMatchObject({
						image: "registry.cloudflare.com/some-account-id/hello:moon",
					});
					expect(json.target_configuration).not.toHaveProperty("observability");

					rolloutTargetConfiguration = {
						...application.configuration,
						...json.target_configuration,
					};

					expect(rolloutTargetConfiguration).toMatchObject({
						image: "registry.cloudflare.com/some-account-id/hello:moon",
						observability: {
							logs: {
								enabled: true,
							},
						},
					});

					return HttpResponse.json({
						success: true,
						result: {
							id: "rollout-123",
							status: "pending",
							current_configuration: application.configuration,
							target_configuration: rolloutTargetConfiguration,
						},
					});
				})
			);

			await runWrangler("deploy index.js");

			expect(rolloutTargetConfiguration).toMatchObject({
				image: "registry.cloudflare.com/some-account-id/hello:moon",
				observability: {
					logs: {
						enabled: true,
					},
				},
			});
		});

		it.for([
			{
				label: "preserving enabled logs",
				observability: { enabled: true },
				previousObservability: { logs: { enabled: true } },
				expectedPatch: undefined,
			},
			{
				label: "disabling logs",
				observability: { enabled: false },
				previousObservability: { logs: { enabled: true } },
				expectedPatch: { logs: { enabled: false } },
			},
			{
				label: "adding application-level targeting",
				observability: { enabled: true, target_instance_count: 2 },
				previousObservability: {
					logs: { enabled: true },
					target_instance_percentage: 25,
				},
				expectedPatch: {
					logs: { enabled: true },
					target_instance_count: 2,
				},
			},
		])(
			"migrates mixed observability before $label",
			async (
				{ observability, previousObservability, expectedPatch },
				{ expect }
			) => {
				mockGetVersion("Galaxy-Class");
				writeWranglerConfig({
					...DEFAULT_DURABLE_OBJECTS,
					containers: [
						{
							...DEFAULT_CONTAINER_FROM_REGISTRY,
							observability,
						},
					],
				});

				mockGetApplications([
					{
						...sharedGetApplicationResult,
						observability: previousObservability,
						configuration: {
							...sharedGetApplicationResult.configuration,
							observability: { logs: { enabled: true } },
						},
					},
				]);
				const modifySpy = mockTrackApplicationModification();
				const rolloutSpy = mockTrackApplicationRollout();

				await runWrangler("deploy index.js");

				expect(modifySpy).toHaveBeenNthCalledWith(1, {
					observability: { logs: { enabled: true } },
				});
				if (expectedPatch === undefined) {
					expect(modifySpy).toHaveBeenCalledTimes(1);
				} else {
					expect(modifySpy).toHaveBeenCalledTimes(2);
					expect(modifySpy).toHaveBeenNthCalledWith(
						2,
						expect.objectContaining({ observability: expectedPatch })
					);
					expect(modifySpy.mock.calls[1]?.[0]).not.toHaveProperty(
						"configuration.observability"
					);
				}
				expect(rolloutSpy).not.toHaveBeenCalled();
				expect(cliStd.stdout).toContain(
					"Migrated observability configuration for my-container"
				);
				expect(cliStd.stdout).toContain("Applied changes");
				expect(cliStd.stdout).not.toContain("No changes to be made");
			}
		);

		it("waits for an active rollout before migrating mixed observability", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: { enabled: true, target_instance_count: 2 },
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					active_rollout_id: "rollout-123",
					observability: { logs: { enabled: true } },
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: { logs: { enabled: true } },
					},
				},
			]);

			await expect(runWrangler("deploy index.js")).rejects.toThrow(
				"Cannot migrate observability configuration for container my-container while an application rollout is active. Wait for the rollout to finish, then deploy again."
			);
		});

		it("waits for an active rollout before enabling top-level observability over legacy observability", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: { enabled: true },
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					active_rollout_id: "rollout-123",
					observability: { logs: { enabled: false } },
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: { logs: { enabled: true } },
					},
				},
			]);

			await expect(runWrangler("deploy index.js")).rejects.toThrow(
				"Cannot migrate observability configuration for container my-container while an application rollout is active. Wait for the rollout to finish, then deploy again."
			);
		});

		it("can replace an active legacy rollout target while disabling observability for migration", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: { enabled: false },
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: false,
							},
						},
					},
					scheduling_hint: {
						current: {
							instances: 0,
							configuration: {
								image: "registry.cloudflare.com/hello:world",
								observability: {
									logs: {
										enabled: false,
									},
								},
							},
							version: 1,
						},
						target: {
							instances: 0,
							configuration: {
								image: "registry.cloudflare.com/hello:world",
								observability: {
									logs: {
										enabled: true,
									},
								},
							},
							version: 2,
						},
					},
				},
			]);

			mockModifyApplication(expect, {
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
					observability: { logs: { enabled: false } },
				},
			});

			mockCreateApplicationRollout(expect, {
				target_configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
					observability: { logs: { enabled: false } },
				},
			});

			await runWrangler("deploy index.js");
		});

		it("keeps using legacy configuration observability for legacy-enabled apps", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: true,
							},
						},
					},
				},
			]);

			mockModifyApplication(expect, {
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
					observability: { logs: { enabled: false } },
				},
			});

			mockCreateApplicationRollout(expect);

			await runWrangler("deploy index.js");

			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ EDIT my-container
				│
				│   instance_type = "lite"
				│   [containers.configuration.observability.logs]
				│ - enabled = true
				│ + enabled = false
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│
				│
				│  SUCCESS  Modified application my-container (Application ID: abc)
				│
				╰ Applied changes

				"
			`);
		});

		it("keeps using top-level observability and skips rollout for top-level-only changes", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: { enabled: true },
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					observability: {
						logs: {
							enabled: false,
						},
					},
				},
			]);
			const rolloutSpy = mockTrackApplicationRollout();

			mockModifyApplication(expect, {
				observability: {
					logs: { enabled: true },
				},
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
				},
			});

			await runWrangler("deploy index.js");

			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ EDIT my-container
				│
				│   tiers = [ 1, 2 ]
				│   [containers.observability.logs]
				│ - enabled = false
				│ + enabled = true
				│
				│
				│  SUCCESS  Modified application my-container (Application ID: abc)
				│
				╰ Applied changes

				"
			`);
		});

		it.for([
			{
				label: "percentage targeting is removed",
				previousTarget: { target_instance_percentage: 25 },
				nextTarget: {},
				removedSetting: "target_instance_percentage = 25",
				addedSetting: undefined,
			},
			{
				label: "count targeting is removed",
				previousTarget: { target_instance_count: 2 },
				nextTarget: {},
				removedSetting: "target_instance_count = 2",
				addedSetting: undefined,
			},
			{
				label: "percentage targeting changes to count targeting",
				previousTarget: { target_instance_percentage: 25 },
				nextTarget: { target_instance_count: 2 },
				removedSetting: "target_instance_percentage = 25",
				addedSetting: "target_instance_count = 2",
			},
		])(
			"updates top-level observability when $label",
			async (
				{ previousTarget, nextTarget, removedSetting, addedSetting },
				{ expect }
			) => {
				mockGetVersion("Galaxy-Class");
				writeWranglerConfig({
					...DEFAULT_DURABLE_OBJECTS,
					containers: [
						{
							...DEFAULT_CONTAINER_FROM_REGISTRY,
							observability: {
								enabled: true,
								...nextTarget,
							},
						},
					],
				});

				mockGetApplications([
					{
						...sharedGetApplicationResult,
						observability: {
							logs: { enabled: true },
							...previousTarget,
						},
					},
				]);
				const modifySpy = mockTrackApplicationModification();
				const rolloutSpy = mockTrackApplicationRollout();

				await runWrangler("deploy index.js");

				expect(modifySpy).toHaveBeenCalledWith(
					expect.objectContaining({
						observability: {
							logs: { enabled: true },
							...nextTarget,
						},
					})
				);
				expect(rolloutSpy).not.toHaveBeenCalled();
				expect(cliStd.stdout).toContain(`- ${removedSetting}`);
				if (addedSetting !== undefined) {
					expect(cliStd.stdout).toContain(`+ ${addedSetting}`);
				}
			}
		);

		it("detects no changes when top-level observability already matches", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				observability: { enabled: true },
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					observability: {
						logs: {
							enabled: true,
						},
					},
				},
			]);
			const modifySpy = mockTrackApplicationModification();
			const rolloutSpy = mockTrackApplicationRollout();

			await runWrangler("deploy index.js");

			expect(modifySpy).not.toHaveBeenCalled();
			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ no changes my-container
				│
				╰ No changes to be made

				"
			`);
		});

		it("avoids no-op migration churn when legacy observability is already disabled", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: false,
							},
						},
					},
				},
			]);
			const modifySpy = mockTrackApplicationModification();
			const rolloutSpy = mockTrackApplicationRollout();

			await runWrangler("deploy index.js");

			expect(modifySpy).not.toHaveBeenCalled();
			expect(rolloutSpy).not.toHaveBeenCalled();
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ no changes my-container
				│
				╰ No changes to be made

				"
			`);
		});

		it("throws a local error when application-level targeting is added before disabling legacy observability", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: {
							enabled: true,
							target_instance_percentage: 10,
						},
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					configuration: {
						...sharedGetApplicationResult.configuration,
						observability: {
							logs: {
								enabled: true,
							},
						},
					},
				},
			]);

			await expect(runWrangler("deploy index.js")).rejects.toThrow(
				"Application-level observability targeting cannot be enabled for container my-container while it still uses legacy rollout-based observability. Set containers[].observability.enabled = false in your wrangler.toml and deploy once, then deploy again with target_instance_percentage or target_instance_count."
			);
		});

		it("throws a local error when an active rollout still targets legacy observability", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			const config = {
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						observability: {
							enabled: true,
							target_instance_count: 2,
						},
					},
				],
			};
			writeWranglerConfig(config, "./wrangler.jsonc");
			writeRedirectedWranglerConfig({
				...config,
				userConfigPath: "./wrangler.jsonc",
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					scheduling_hint: {
						current: {
							instances: 0,
							configuration: {
								image: "registry.cloudflare.com/hello:world",
							},
							version: 1,
						},
						target: {
							instances: 0,
							configuration: {
								image: "registry.cloudflare.com/hello:world",
								observability: {
									logs: {
										enabled: true,
									},
								},
							},
							version: 2,
						},
					},
				},
			]);

			await expect(runWrangler("deploy index.js")).rejects.toThrow(
				"Application-level observability targeting cannot be enabled for container my-container while it still uses legacy rollout-based observability. Set containers[].observability.enabled = false in your wrangler.jsonc and deploy once, then deploy again with target_instance_percentage or target_instance_count."
			);
		});

		it("still creates a rollout when top-level observability changes alongside deployment config", async ({
			expect,
		}) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						image: "registry.cloudflare.com/hello:moon",
						observability: { enabled: true },
					},
				],
			});

			mockGetApplications([
				{
					...sharedGetApplicationResult,
					observability: {
						logs: {
							enabled: false,
						},
					},
				},
			]);

			mockModifyApplication(expect, {
				observability: {
					logs: { enabled: true },
				},
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:moon",
				},
			});
			mockCreateApplicationRollout(expect, {
				target_configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:moon",
				},
			});

			await runWrangler("deploy index.js");

			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ EDIT my-container
				│
				│   scheduling_policy = "default"
				│   [containers.configuration]
				│ - image = "registry.cloudflare.com/some-account-id/hello:world"
				│ + image = "registry.cloudflare.com/some-account-id/hello:moon"
				│   instance_type = "lite"
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│   [containers.observability.logs]
				│ - enabled = false
				│ + enabled = true
				│
				│
				│  SUCCESS  Modified application my-container (Application ID: abc)
				│
				╰ Applied changes

				"
			`);
		});
	});

	it("should expand image names from managed registry", async ({ expect }) => {
		mockGetVersion("Galaxy-Class");
		const registry = getCloudflareContainerRegistry();
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					name: "my-container",
					max_instances: 10,
					class_name: "ExampleDurableObject",
					image: `${registry}/hello:1.0`,
					instance_type: "lite",
					constraints: {
						tiers: [2],
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			configuration: {
				image: `${registry}/some-account-id/hello:1.0`,
				instance_type: InstanceType.LITE,
			},
		});

		await runWrangler("deploy index.js");

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:1.0"
			│   instance_type = "lite"
			│
			│   [containers.constraints]
			│   tiers = [ 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	describe("affinities", () => {
		it("may be specified on creation", async ({ expect }) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						affinities: {
							hardware_generation: "highest-overall-performance",
						},
					},
				],
			});

			mockGetApplications([]);

			mockCreateApplication(expect);

			await runWrangler("deploy index.js");

			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ NEW my-container
				│
				│   [[containers]]
				│   name = "my-container"
				│   scheduling_policy = "default"
				│   instances = 0
				│   max_instances = 10
				│   rollout_active_grace_period = 0
				│
				│   [containers.configuration]
				│   image = "registry.cloudflare.com/some-account-id/hello:world"
				│   instance_type = "lite"
				│
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│
				│   [containers.affinities]
				│   hardware_generation = "highest-overall-performance"
				│
				│   [containers.durable_objects]
				│   namespace_id = "1"
				│
				│
				│  SUCCESS  Created application my-container (Application ID: undefined)
				│
				╰ Applied changes

				"
			`);
		});

		it("may be specified on modification", async ({ expect }) => {
			mockGetVersion("Galaxy-Class");
			writeWranglerConfig({
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						affinities: {
							hardware_generation: "highest-overall-performance",
						},
					},
				],
			});

			mockGetApplications([
				{
					id: "abc",
					name: "my-container",
					instances: 0,
					max_instances: 10,
					created_at: new Date().toString(),
					version: 1,
					account_id: "1",
					scheduling_policy: SchedulingPolicy.DEFAULT,
					rollout_active_grace_period: 0,
					configuration: {
						image: "registry.cloudflare.com/hello:world",
						disk: {
							size: "2GB",
							size_mb: 2000,
						},
						vcpu: 0.0625,
						memory: "256MB",
						memory_mib: 256,
					},
					constraints: {
						tiers: [1, 2],
					},
					durable_objects: {
						namespace_id: "1",
					},
				},
			]);

			mockModifyApplication(expect, {
				affinities: {
					hardware_generation:
						ApplicationAffinityHardwareGeneration.HIGHEST_OVERALL_PERFORMANCE,
				},
			});
			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
			});

			await runWrangler("deploy index.js");

			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ EDIT my-container
				│
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│ + [containers.affinities]
				│ + hardware_generation = "highest-overall-performance"
				│
				│
				│  SUCCESS  Modified application my-container (Application ID: abc)
				│
				╰ Applied changes

				"
			`);
		});
	});

	it("should not repush image if it already exists remotely", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		const containerName = "my-container";
		const tag = "Galaxy";
		const localTag = TEST_CONTAINER_BUILD_TAG;
		vi.mocked(spawn).mockReset();
		vi.mocked(spawn)
			.mockImplementationOnce(mockDockerInfo(expect))
			.mockImplementationOnce(
				mockDockerBuild(
					expect,
					containerName,
					localTag,
					"FROM scratch",
					process.cwd()
				)
			)
			.mockImplementationOnce(
				mockDockerImageInspectDigestsWithRepoDigest(
					expect,
					containerName,
					localTag,
					tag
				)
			)
			.mockImplementationOnce(
				mockDockerImageInspectSize(expect, containerName, localTag)
			)
			.mockImplementationOnce(mockDockerLogin(expect, "mockpassword"))
			// Mock docker image rm call since we skip the push
			.mockImplementationOnce(
				mockDockerImageDelete(expect, containerName, localTag)
			);
		// // Add fallback mocks in case we fall through to push (for debugging)
		// .mockImplementationOnce(
		// 	mockDockerTag(containerName, `some-account-id/${containerName}`, tag)
		// )
		// .mockImplementationOnce(
		// 	mockDockerPush(`some-account-id/${containerName}`, tag)
		// )
		// .mockImplementationOnce(
		// 	mockDockerImageDelete(`some-account-id/${containerName}`, tag)
		// );

		vi.mocked(execFileSync).mockImplementation(
			(_file: string, args?: readonly string[]) => {
				if (args && args[0] === "manifest" && args[1] === "inspect") {
					// Verify the format: registry.cloudflare.com/account-id/image@hash
					expect(args[3]).toBe(
						`${getCloudflareContainerRegistry()}/some-account-id/${containerName}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
					);
					// Return a manifest that matches the sha, indicating the image exists remotely
					return JSON.stringify({
						Descriptor: {
							digest:
								"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						},
					});
				}
				return "";
			}
		);

		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 10,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 0,
				configuration: {
					image: `${getCloudflareContainerRegistry()}/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);

		await runWrangler("deploy index.js");

		expect(std.out).toContain("Image already exists remotely, skipping push");
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ no changes my-container
			│
			╰ No changes to be made

			"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
	});

	it("should use digest when an existing tagged image already exists remotely", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		const containerName = "my-container";
		const tag = "Galaxy";
		const localTag = TEST_CONTAINER_BUILD_TAG;
		vi.mocked(spawn).mockReset();
		vi.mocked(spawn)
			.mockImplementationOnce(mockDockerInfo(expect))
			.mockImplementationOnce(
				mockDockerBuild(
					expect,
					containerName,
					localTag,
					"FROM scratch",
					process.cwd()
				)
			)
			.mockImplementationOnce(
				mockDockerImageInspectDigestsWithRepoDigest(
					expect,
					containerName,
					localTag,
					tag
				)
			)
			.mockImplementationOnce(
				mockDockerImageInspectSize(expect, containerName, localTag)
			)
			.mockImplementationOnce(mockDockerLogin(expect, "mockpassword"))
			.mockImplementationOnce(
				mockDockerImageDelete(expect, containerName, localTag)
			);
		vi.mocked(execFileSync).mockImplementation(
			(_file: string, args?: readonly string[]) => {
				if (args && args[0] === "manifest" && args[1] === "inspect") {
					expect(args[3]).toBe(
						`${getCloudflareContainerRegistry()}/some-account-id/${containerName}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
					);
					return JSON.stringify({
						Descriptor: {
							digest:
								"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						},
					});
				}
				return "";
			}
		);

		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});
		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 10,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 0,
				configuration: {
					image: `${getCloudflareContainerRegistry()}/some-account-id/my-container:Galaxy`,
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		mockGenerateImageRegistryCredentials(expect);
		mockModifyApplication(expect, {
			configuration: {
				image: `${getCloudflareContainerRegistry()}/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
			},
		});
		mockCreateApplicationRollout(expect, {
			description: "Progressive update",
			strategy: "rolling",
			kind: "full_auto",
		});

		await runWrangler("deploy index.js");

		expect(std.out).toContain("Image already exists remotely, skipping push");
		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ EDIT my-container
			│
			│   scheduling_policy = "default"
			│   [containers.configuration]
			│ - image = "registry.cloudflare.com/some-account-id/my-container:Galaxy"
			│ + image = "registry.cloudflare.com/some-account-id/my-container@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
			│   instance_type = "lite"
			│   [containers.constraints]
			│
			│
			│  SUCCESS  Modified application my-container (Application ID: abc)
			│
			╰ Applied changes

			"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
	});

	it("should enable ssh when provided for new container", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					ssh: {
						enabled: true,
						port: 1010,
					},
					authorized_keys: [
						{
							name: "jeff",
							public_key:
								"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm",
						},
					],
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				wrangler_ssh: {
					enabled: true,
					port: 1010,
				},
				authorized_keys: [
					{
						name: "jeff",
						public_key:
							"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm",
					},
				],
			},
		});

		await runWrangler("deploy index.js");

		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(std.err).toBe("");

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ NEW my-container
			│
			│   [[containers]]
			│   name = "my-container"
			│   scheduling_policy = "default"
			│   instances = 0
			│   max_instances = 10
			│   rollout_active_grace_period = 0
			│
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│   instance_type = "lite"
			│
			│   [containers.configuration.ssh]
			│   enabled = true
			│   port = 1010
			│
			│   [[containers.configuration.authorized_keys]]
			│   name = "jeff"
			│   public_key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm"
			│
			│   [containers.constraints]
			│   tiers = [ 1, 2 ]
			│
			│   [containers.durable_objects]
			│   namespace_id = "1"
			│
			│
			│  SUCCESS  Created application my-container (Application ID: undefined)
			│
			╰ Applied changes

			"
		`);
	});

	it("normalizes the diff when enabling ssh on an application without an inferable instance type", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					ssh: {
						enabled: true,
					},
					authorized_keys: [
						{
							name: "jeff",
							public_key:
								"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm",
						},
					],
				},
			],
		});

		mockGetApplications([
			{
				id: "abc",
				instances: 0,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				name: "my-container",
				max_instances: 10,
				scheduling_policy: SchedulingPolicy.DEFAULT,
				configuration: {
					image: "registry.cloudflare.com/hello:world",
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);

		mockModifyApplication(expect, {
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				wrangler_ssh: {
					enabled: true,
				},
				authorized_keys: [
					{
						name: "jeff",
						public_key:
							"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm",
					},
				],
			},
		});

		mockCreateApplicationRollout(expect, {
			description: "Progressive update",
			strategy: "rolling",
			kind: "full_auto",
		});

		await runWrangler("deploy index.js");

		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);

		expect(cliStd.stdout).toMatchInlineSnapshot(`
			"╭ Deploy a container application deploy changes to your application
			│
			│ Container application changes
			│
			├ EDIT my-container
			│
			│   max_instances = 10
			│   name = "my-container"
			│   scheduling_policy = "default"
			│ + rollout_active_grace_period = 0
			│   [containers.configuration]
			│   image = "registry.cloudflare.com/some-account-id/hello:world"
			│ + instance_type = "lite"
			│ + [[containers.configuration.authorized_keys]]
			│ + name = "jeff"
			│ + public_key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC0chNcjRotdsxXTwPPNoqVCGn4EcEWdUkkBPNm/v4gm"
			│ + [containers.configuration.ssh]
			│ + enabled = true
			│ + [containers.constraints]
			│ + tiers = [ 1, 2 ]
			│
			│
			│  SUCCESS  Modified application my-container (Application ID: abc)
			│
			╰ Applied changes

			"
		`);
	});

	it("enables ssh when provided in wrangler.jsonc", async ({ expect }) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig(
			{
				...DEFAULT_DURABLE_OBJECTS,
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						ssh: {
							enabled: true,
							port: 2022,
						},
					},
				],
			},
			"./wrangler.jsonc"
		);

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				wrangler_ssh: {
					enabled: true,
					port: 2022,
				},
			},
		});

		await runWrangler("deploy index.js --config ./wrangler.jsonc");

		expect(std.warn).toMatchInlineSnapshot(`
			"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


			  \`wrangler deploy\` detected deprecated scheduling in your configuration:
			    - my-container (class: ExampleDurableObject)

			  The default scheduling policy is assumed when no policy is specified.

			  Migrate to Durable Object scheduling. Existing applications need
			  code changes and a replacement application; changing the setting alone will
			  not migrate them.

			  This warning does not block deployment.
			  Migration guide:
			  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

			"
		`);
		expect(std.err).toBe("");
	});

	it("accepts wrangler_ssh as a backward-compatible alias", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					wrangler_ssh: {
						enabled: true,
						port: 2222,
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			scheduling_policy: SchedulingPolicy.DEFAULT,
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				wrangler_ssh: {
					enabled: true,
					port: 2222,
				},
			},
		});

		await runWrangler("deploy index.js");

		expect(std.warn).toContain("Processing wrangler.toml configuration:");
		expect(std.warn).toContain(
			'"containers.wrangler_ssh" is deprecated. Use "containers.ssh" instead.'
		);
		expect(std.err).toBe("");
	});

	it("should validate containers.ssh fields", async ({ expect }) => {
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					ssh: {
						// @ts-expect-error - intentionally invalid to test config validation
						enabled: "true",
						port: 70000,
					},
				},
			],
		});

		await expect(runWrangler("deploy index.js")).rejects.toThrow(
			/containers\.ssh\.enabled must be a boolean[\s\S]*containers\.ssh\.port must be a number between 1 and 65535 inclusive/
		);
	});

	describe("ctx.exports", async () => {
		// note how mockGetVersion is NOT mocked in any of these, unlike the other tests.
		// instead we mock the list durable objects endpoint, which the ctx.exports path uses instead
		it("should be able to deploy a new container", async ({ expect }) => {
			writeWranglerConfig({
				// no DO!
				migrations: [
					{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] },
				],
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_active_grace_period: 600,
					},
				],
			});

			mockGetApplications([]);
			mockListDurableObjects([
				{
					id: "preview-id",
					name: "preview",
					script: "test-name",
					class: "ExampleDurableObject",
					preview: { id: "preview", slug: "preview", name: "preview" },
				},
				{
					id: "some-id",
					name: "name",
					script: "test-name",
					class: "ExampleDurableObject",
				},
			]);
			mockUploadWorkerRequest({
				expectedBindings: [],
				useOldUploadApi: true,
				expectedContainers: [
					{ name: "my-container", class_name: "ExampleDurableObject" },
				],
			});
			mockCreateApplication(expect, {
				name: "my-container",
				max_instances: 10,
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 600,
				durable_objects: {
					namespace_id: "some-id",
				},
			});

			await runWrangler("deploy index.js");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				The following containers are available:
				- my-container (registry.cloudflare.com/hello:world)

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


				  \`wrangler deploy\` detected deprecated scheduling in your configuration:
				    - my-container (class: ExampleDurableObject)

				  The default scheduling policy is assumed when no policy is specified.

				  Migrate to Durable Object scheduling. Existing applications need
				  code changes and a replacement application; changing the setting alone will
				  not migrate them.

				  This warning does not block deployment.
				  Migration guide:
				  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

				"
			`);
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ NEW my-container
				│
				│   [[containers]]
				│   name = "my-container"
				│   scheduling_policy = "default"
				│   instances = 0
				│   max_instances = 10
				│   rollout_active_grace_period = 600
				│
				│   [containers.configuration]
				│   image = "registry.cloudflare.com/some-account-id/hello:world"
				│   instance_type = "lite"
				│
				│   [containers.constraints]
				│   tiers = [ 1, 2 ]
				│
				│   [containers.durable_objects]
				│   namespace_id = "some-id"
				│
				│
				│  SUCCESS  Created application my-container (Application ID: undefined)
				│
				╰ Applied changes

				"
			`);
		});

		it("should find a durable object namespace after the first page", async ({
			expect,
		}) => {
			writeWranglerConfig({
				migrations: [
					{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] },
				],
				containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
			});

			const requestedPages: string[] = [];
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/durable_objects/namespaces",
					({ request }) => {
						const url = new URL(request.url);
						expect(url.searchParams.get("per_page")).toBe("1000");
						const page = url.searchParams.get("page") ?? "1";
						requestedPages.push(page);

						const durableObjects =
							page === "1"
								? Array.from({ length: 1000 }, (_, index) => ({
										id: `other-id-${index}`,
										name: `other-name-${index}`,
										script: "other-script",
										class: "OtherDurableObject",
										use_sqlite: true,
									}))
								: [
										{
											id: "target-id",
											name: "target-name",
											script: "test-name",
											class: "ExampleDurableObject",
											use_sqlite: true,
										},
									];

						return HttpResponse.json(
							createFetchResult(durableObjects, true, [], [], {
								page: Number(page),
								per_page: 1000,
								count: durableObjects.length,
								total_count: 1001,
							})
						);
					}
				)
			);
			mockGetApplications([]);
			mockUploadWorkerRequest({
				expectedBindings: [],
				useOldUploadApi: true,
				expectedContainers: [
					{ name: "my-container", class_name: "ExampleDurableObject" },
				],
			});
			mockCreateApplication(expect, {
				name: "my-container",
				max_instances: 10,
				scheduling_policy: SchedulingPolicy.DEFAULT,
				durable_objects: {
					namespace_id: "target-id",
				},
			});

			await runWrangler("deploy index.js");

			expect(requestedPages).toEqual(["1", "2"]);
		});

		it("should be able to deploy a container referenced from a declarative durable object export", async ({
			expect,
		}) => {
			writeWranglerConfig({
				// The container carries no `class_name`; the Durable Object's `exports`
				// entry references it by name instead.
				containers: [
					{
						name: "my-container",
						max_instances: 10,
						image: "registry.cloudflare.com/hello:world",
						rollout_active_grace_period: 600,
					},
				],
				exports: {
					ExampleDurableObject: {
						type: "durable-object",
						storage: "sqlite",
						container: "my-container",
					},
				},
			});

			mockGetApplications([]);
			mockListDurableObjects([
				{
					id: "some-id",
					name: "name",
					script: "test-name",
					class: "ExampleDurableObject",
				},
			]);
			mockUploadWorkerRequest({
				expectedBindings: [],
				useOldUploadApi: true,
				// Both sides of the link are sent as configured: the container has no
				// `class_name`, and the `exports` entry names the container.
				expectedContainers: [{ name: "my-container" }],
				expectedExports: {
					ExampleDurableObject: {
						type: "durable-object",
						storage: "sqlite",
						container: "my-container",
					},
				},
				expectedMigrations: undefined,
			});
			mockCreateApplication(expect, {
				name: "my-container",
				max_instances: 10,
				scheduling_policy: SchedulingPolicy.DEFAULT,
				rollout_active_grace_period: 600,
				durable_objects: {
					namespace_id: "some-id",
				},
			});

			await runWrangler("deploy index.js");

			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


				  \`wrangler deploy\` detected deprecated scheduling in your configuration:
				    - my-container (class: ExampleDurableObject)

				  The default scheduling policy is assumed when no policy is specified.

				  Migrate to Durable Object scheduling. Existing applications need
				  code changes and a replacement application; changing the setting alone will
				  not migrate them.

				  This warning does not block deployment.
				  Migration guide:
				  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

				"
			`);
			expect(cliStd.stdout).toContain("NEW my-container");
			expect(cliStd.stdout).toContain(
				"SUCCESS  Created application my-container"
			);
		});

		it.for(["populated", "fedramp", "empty"] as const)(
			"deploys a name-only managed Container export with %s images",
			async (imageMap, { expect }) => {
				const image = `${imageMap === "fedramp" ? "frm." : ""}registry.cloudflare.com/some-account-id/app@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`;
				const imageRefs: Record<string, string> =
					imageMap === "empty" ? {} : { app: image };
				const namespaceId = "14758f1afd44c09b7992073ccf00b43d";
				const exports = {
					Sandbox: {
						type: "durable-object" as const,
						storage: "sqlite" as const,
						container: "managed-app",
					},
				};
				writeWranglerConfig({
					containers: [
						{
							name: "managed-app",
							scheduling_policy: "durable_object",
							observability: { logs: { enabled: true } },
							ssh: { enabled: true },
							authorized_keys: [
								{ name: "laptop", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1" },
							],
							unsafe: { configuration: { experimental_flags: ["test-flag"] } },
							...(imageMap !== "empty" && {
								images: {
									app: {
										image,
										...(imageMap === "fedramp" && {
											jurisdictions: ["fedramp" as const],
										}),
									},
								},
							}),
						},
					],
					exports,
				});
				fs.writeFileSync(
					"index.js",
					"export class Sandbox {}; export default {};"
				);
				mockUploadWorkerRequest({
					useOldUploadApi: true,
					expectedBindings: [],
					expectedContainers: [
						{
							name: "managed-app",
							class_name: "Sandbox",
							...(imageMap !== "empty" && { images: imageRefs }),
						},
					],
					expectedExports: exports,
					expectedMigrations: undefined,
				});
				mockListDurableObjects([
					{
						id: "unrelated",
						name: "managed-app",
						script: "test-name",
						class: "Unrelated",
					},
					{
						id: namespaceId,
						name: "sandbox-namespace",
						script: "test-name",
						class: "Sandbox",
					},
				]);
				const preparationRequests: unknown[] = [];
				const applicationRequests: unknown[] = [];
				msw.use(
					http.post("*/image-preparations", async ({ request }) => {
						preparationRequests.push(await request.json());
						return HttpResponse.json(
							createFetchResult({
								image,
								status: ContainerImagePreparationStatus.READY,
							})
						);
					}),
					http.post("*/applications", async ({ request }) => {
						const body = await request.json();
						applicationRequests.push(body);
						return HttpResponse.json(createFetchResult(body));
					})
				);

				await runWrangler("deploy index.js");

				expect(preparationRequests).toEqual(
					imageMap === "empty" ? [] : [{ image }]
				);
				expect(applicationRequests).toEqual([
					{
						...expectedDurableObjectApplicationRequest(
							"managed-app",
							namespaceId
						),
						configuration: {
							experimental_flags: ["test-flag"],
							wrangler_ssh: { enabled: true },
							authorized_keys: [
								{
									name: "laptop",
									public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1",
								},
							],
						},
						observability: { logs: { enabled: true } },
					},
				]);
				expect(spawn).not.toHaveBeenCalled();
			}
		);

		it("should error if a container name has been used before but attached to a different DO", async ({
			expect,
		}) => {
			writeWranglerConfig({
				migrations: [
					{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] },
				],
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_active_grace_period: 600,
					},
				],
			});

			mockGetApplications([
				{
					id: "abc",
					name: "my-container",
					instances: 0,
					max_instances: 10,
					created_at: new Date().toString(),
					version: 1,
					account_id: "1",
					scheduling_policy: SchedulingPolicy.DEFAULT,
					rollout_active_grace_period: 0,
					configuration: {
						image: `${getCloudflareContainerRegistry()}/some-account-id/my-container:Galaxy`,
						disk: {
							size: "2GB",
							size_mb: 2000,
						},
						vcpu: 0.0625,
						memory: "256MB",
						memory_mib: 256,
					},
					constraints: {
						tiers: [1, 2],
					},
					durable_objects: {
						namespace_id: "something-else",
					},
				},
			]);
			mockListDurableObjects([
				{
					id: "something",
					name: "name",
					script: "test-name",
					class: "ExampleDurableObject",
				},
			]);
			mockUploadWorkerRequest({
				expectedBindings: [],
				useOldUploadApi: true,
				expectedContainers: [
					{ name: "my-container", class_name: "ExampleDurableObject" },
				],
			});

			await expect(
				runWrangler("deploy index.js")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: There is already an application with the name my-container deployed that is associated with a different durable object namespace (something-else). Either change the container name or delete the existing application first.]`
			);
		});

		it("should be able to redeploy an existing application", async ({
			expect,
		}) => {
			writeWranglerConfig({
				migrations: [
					{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] },
				],
				containers: [
					{
						...DEFAULT_CONTAINER_FROM_REGISTRY,
						rollout_active_grace_period: 600,
					},
				],
			});
			mockUploadWorkerRequest({
				expectedBindings: [],
				useOldUploadApi: true,
				expectedContainers: [
					{ name: "my-container", class_name: "ExampleDurableObject" },
				],
			});
			mockListDurableObjects([
				{
					id: "something",
					name: "name",
					script: "test-name",
					class: "ExampleDurableObject",
				},
			]);
			mockGetApplications([
				{
					id: "abc",
					name: "my-container",
					instances: 0,
					max_instances: 2,
					created_at: new Date().toString(),
					version: 1,
					account_id: "1",
					scheduling_policy: SchedulingPolicy.DEFAULT,
					configuration: {
						image: "registry.cloudflare.com/some-account-id/hello:world",
						disk: {
							size: "2GB",
							size_mb: 2000,
						},
						vcpu: 0.0625,
						memory: "256MB",
						memory_mib: 256,
					},
					constraints: {
						tiers: [1, 2],
					},
					durable_objects: {
						namespace_id: "something",
					},
					rollout_active_grace_period: 500,
				},
			]);
			fs.writeFileSync("./Dockerfile", "FROM scratch");
			mockGenerateImageRegistryCredentials(expect);
			mockModifyApplication(expect, {
				configuration: {
					image: "registry.cloudflare.com/some-account-id/hello:world",
				},
				max_instances: 10,
				rollout_active_grace_period: 600,
			});
			mockCreateApplicationRollout(expect, {
				description: "Progressive update",
				strategy: "rolling",
				kind: "full_auto",
			});
			await runWrangler("deploy index.js");

			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mDEPRECATED: Legacy container scheduling[0m


				  \`wrangler deploy\` detected deprecated scheduling in your configuration:
				    - my-container (class: ExampleDurableObject)

				  The default scheduling policy is assumed when no policy is specified.

				  Migrate to Durable Object scheduling. Existing applications need
				  code changes and a replacement application; changing the setting alone will
				  not migrate them.

				  This warning does not block deployment.
				  Migration guide:
				  [4mhttps://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/[0m

				"
			`);
			expect(cliStd.stdout).toMatchInlineSnapshot(`
				"╭ Deploy a container application deploy changes to your application
				│
				│ Container application changes
				│
				├ EDIT my-container
				│
				│   [[containers]]
				│ - max_instances = 2
				│ + max_instances = 10
				│   name = "my-container"
				│ - rollout_active_grace_period = 500
				│ + rollout_active_grace_period = 600
				│   scheduling_policy = "default"
				│   [containers.configuration]
				│
				│
				│  SUCCESS  Modified application my-container (Application ID: abc)
				│
				╰ Applied changes

				"
			`);
		});
	});
});

// This is a separate describe block because we intentionally do not mock any
// API tokens, account ID, or authorization. The purpose of these tests is to
// ensure that --dry-run mode works without requiring any API access.
describe("wrangler deploy with containers dry run", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	const cliStd = mockCLIOutput();
	beforeEach(() => {
		clearCachedAccount();
		assert(process.env.CLOUDFLARE_API_TOKEN === undefined);
		vi.mocked(spawn).mockReset();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("builds the image without pushing when given a dockerfile", async ({
		expect,
	}) => {
		// Reduced mock chain for dry run (no push)
		vi.mocked(spawn)
			.mockImplementationOnce(mockDockerInfo(expect))
			.mockImplementationOnce(
				mockDockerBuild(
					expect,
					"my-container",
					TEST_CONTAINER_BUILD_TAG,
					"FROM scratch",
					process.cwd()
				)
			)
			.mockImplementationOnce(
				mockDockerImageDelete(expect, "my-container", TEST_CONTAINER_BUILD_TAG)
			);
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/docker");
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});

		await runWrangler("deploy --dry-run index.js");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Building image my-container:wrangler-11111111-1111-4111-8111-111111111111
			Total Upload: xx KiB / gzip: xx KiB
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (<cwd>/Dockerfile)

			--dry-run: exiting now."
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`""`);
	});

	it("does not build when --containers-rollout=none", async ({ expect }) => {
		// Reduced mock chain for dry run (no delete, push)
		vi.mocked(spawn)
			.mockImplementationOnce(mockDockerInfo(expect))
			.mockImplementationOnce(
				mockDockerBuild(
					expect,
					"my-container",
					"worker",
					"FROM scratch",
					process.cwd()
				)
			);
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/docker");
		fs.writeFileSync("./Dockerfile", "FROM scratch");
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_DOCKERFILE],
		});

		await runWrangler("deploy --dry-run --containers-rollout=none index.js");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (<cwd>/Dockerfile)

			--dry-run: exiting now."
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`""`);
	});

	it("does not push when given a registry link", async ({ expect }) => {
		// No docker mocks at all

		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
		});

		await runWrangler("deploy --dry-run index.js");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Your Worker has access to the following bindings:
			Binding                                            Resource
			env.EXAMPLE_DO_BINDING (ExampleDurableObject)      Durable Object

			The following containers are available:
			- my-container (registry.cloudflare.com/hello:world)

			--dry-run: exiting now."
		`);
		expect(cliStd.stdout).toMatchInlineSnapshot(`""`);
	});
});

describe("wrangler deploy with containers and dispatch namespace", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	const cliStd = mockCLIOutput();
	mockAccountId();
	mockApiToken();
	beforeEach(() => {
		msw.use(...mswSuccessDeploymentScriptMetadata);
		msw.use(...mswListNewDeploymentsLatestFull);
		msw.use(
			http.get(
				`*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/secrets`,
				() => HttpResponse.json(createFetchResult([])),
				{ once: false }
			)
		);
		mockContainersAccount();
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/usr/bin/docker");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("should deploy containers when using --dispatch-namespace", async ({
		expect,
	}) => {
		mockServiceScriptData({
			script: { id: "test-name", migration_tag: "v1" },
			dispatchNamespace: "test-namespace",
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
				},
			],
			useOldUploadApi: true,
			expectedDispatchNamespace: "test-namespace",
			expectedContainers: [
				{ name: "my-container", class_name: "ExampleDurableObject" },
			],
		});
		mockListDurableObjects([
			{
				id: "normal",
				name: "normal",
				script: "test-name",
				class: "ExampleDurableObject",
			},
			{
				id: "other",
				name: "other",
				script: "test-name",
				class: "ExampleDurableObject",
				dispatch_namespace: "other-namespace",
			},
			{
				id: "preview",
				name: "preview",
				script: "test-name",
				class: "ExampleDurableObject",
				dispatch_namespace: "test-namespace",
				preview: { id: "preview", slug: "preview", name: "preview" },
			},
			{
				id: "1",
				name: "target",
				script: "test-name",
				class: "ExampleDurableObject",
				dispatch_namespace: "test-namespace",
			},
		]);
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			durable_objects: {
				namespace_id: "1",
			},
		});

		await runWrangler("deploy index.js --dispatch-namespace test-namespace");

		expect(std.out).toContain("Uploaded test-name");
		expect(std.out).toContain("Dispatch Namespace: test-namespace");
		expect(std.out).toContain("Current Version ID: Galaxy-Class");
		expect(cliStd.stdout).toContain("my-container");
		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("creates a managed Container in its own dispatch namespace", async ({
		expect,
	}) => {
		msw.use(
			http.get("*/applications/correct", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "Application not found" },
					]),
					{ status: 404 }
				)
			)
		);
		mockServiceScriptData({
			script: { id: "test-name", migration_tag: "v1" },
			dispatchNamespace: "target",
		});
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					name: "managed",
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
				},
			],
		});
		mockUploadWorkerRequest({
			useOldUploadApi: true,
			expectedDispatchNamespace: "target",
			expectedContainers: [
				{ name: "managed", class_name: "ExampleDurableObject" },
			],
		});
		mockListDurableObjects([
			{
				id: "regular",
				name: "regular",
				script: "test-name",
				class: "ExampleDurableObject",
			},
			{
				id: "other",
				name: "other",
				script: "test-name",
				class: "ExampleDurableObject",
				dispatch_namespace: "other",
			},
			{
				id: "correct",
				name: "managed",
				script: "test-name",
				class: "ExampleDurableObject",
				dispatch_namespace: "target",
			},
		]);
		mockCreateApplication(expect, {
			name: "managed",
			scheduling_policy: SchedulingPolicy.DURABLE_OBJECT,
			durable_objects: { namespace_id: "correct" },
		});
		await runWrangler("deploy index.js --dispatch-namespace target");
	});
	it.for<{ description: string; containers: RawConfig["containers"] }>([
		{ description: "omitted", containers: undefined },
		{ description: "empty", containers: [] },
		{
			description: "renamed",
			containers: [
				{
					name: "renamed",
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
				},
			],
		},
		{
			description: "scheduler-backed",
			containers: [DEFAULT_CONTAINER_FROM_REGISTRY],
		},
		{
			description: "mixed with an additional class",
			containers: [
				DEFAULT_CONTAINER_FROM_REGISTRY,
				{
					name: "added",
					class_name: "AddedDurableObject",
					scheduling_policy: "durable_object",
				},
			],
		},
	])(
		"rejects rollout skip before uploading an existing dispatch script with $description local containers",
		async ({ containers }, { expect }) => {
			mockServiceScriptData({
				script: { id: "test-name", migration_tag: "v1" },
				dispatchNamespace: "test-namespace",
			});
			fs.writeFileSync(
				"index.js",
				"export class ExampleDurableObject {}; export class AddedDurableObject {}; export default {};"
			);
			writeWranglerConfig({
				durable_objects: {
					bindings: [
						{ name: "EXAMPLE", class_name: "ExampleDurableObject" },
						{ name: "ADDED", class_name: "AddedDurableObject" },
					],
				},
				migrations: [
					{
						tag: "v1",
						new_sqlite_classes: ["ExampleDurableObject", "AddedDurableObject"],
					},
				],
				...(containers === undefined ? {} : { containers }),
			});
			const mutations: string[] = [];
			msw.use(
				http.all("*", ({ request }) => {
					if (request.method !== "GET") {
						mutations.push(request.url);
						return HttpResponse.json(createFetchResult({}));
					}
				})
			);

			await expect(
				runWrangler(
					"deploy index.js --dispatch-namespace test-namespace --containers-rollout=none"
				)
			).rejects.toThrow(
				"Cannot use --containers-rollout=none for an existing dispatch script"
			);

			expect(mutations).toEqual([]);
			expect(spawn).not.toHaveBeenCalled();
		}
	);

	it("should omit Durable Object-managed images for a new dispatch script when rollout is disabled", async ({
		expect,
	}) => {
		mockServiceScriptData({
			dispatchNamespace: "test-namespace",
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					class_name: "ExampleDurableObject",
					name: "EXAMPLE_DO_BINDING",
					type: "durable_object_namespace",
				},
			],
			expectedContainers: [
				{
					name: "test-name-exampledurableobject",
					class_name: "ExampleDurableObject",
				},
			],
			useOldUploadApi: true,
			expectedDispatchNamespace: "test-namespace",
		});
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					class_name: "ExampleDurableObject",
					scheduling_policy: "durable_object",
					images: {
						app: {
							image:
								"registry.cloudflare.com/some-account-id/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						},
					},
				},
			],
		});

		await runWrangler(
			"deploy index.js --dispatch-namespace test-namespace --containers-rollout=none"
		);

		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("containers.unsafe configuration", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	mockAccountId();
	mockApiToken();

	beforeEach(() => {
		setupCommonMocks();
		fs.writeFileSync(
			"index.js",
			`export class ExampleDurableObject {}; export default{};`
		);
	});

	it("should merge containers.unsafe config into create request", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					unsafe: {
						custom_field: "custom_value",
						nested: { field: "nested_value" },
						configuration: { network: "nested_value" },
					},
				},
			],
		});

		mockGetApplications([]);

		mockCreateApplication(expect, {
			name: "my-container",
			max_instances: 10,
			custom_field: "custom_value",
			nested: { field: "nested_value" },
			configuration: {
				// @ts-expect-error - testing with custom unsafe fields
				network: "nested_value",
				image: "registry.cloudflare.com/some-account-id/hello:world",
			},
		});

		await runWrangler("deploy index.js");

		expect(std.err).toMatchInlineSnapshot(`""`);
	});

	it("should merge containers.unsafe config into modify request", async ({
		expect,
	}) => {
		mockGetVersion("Galaxy-Class");
		writeWranglerConfig({
			...DEFAULT_DURABLE_OBJECTS,
			containers: [
				{
					...DEFAULT_CONTAINER_FROM_REGISTRY,
					max_instances: 20,
					rollout_step_percentage: 10,
					unsafe: {
						unsafe_field: "unsafe_value",
						configuration: { network: "unsafe_network_value" },
					},
				},
			],
		});

		mockGetApplications([
			{
				id: "abc",
				name: "my-container",
				instances: 0,
				max_instances: 10,
				created_at: new Date().toString(),
				version: 1,
				account_id: "1",
				scheduling_policy: SchedulingPolicy.DEFAULT,
				configuration: {
					image: "registry.cloudflare.com/some-account-id/my-container:old",
					disk: {
						size: "2GB",
						size_mb: 2000,
					},
					vcpu: 0.0625,
					memory: "256MB",
					memory_mib: 256,
				},
				constraints: {
					tiers: [1, 2],
				},
				durable_objects: {
					namespace_id: "1",
				},
			},
		]);

		mockModifyApplication(expect, {
			max_instances: 20,
			// @ts-expect-error - testing unsafe.containers with custom fields
			unsafe_field: "unsafe_value",
			configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
			},
		});

		mockCreateApplicationRollout(expect, {
			description: "Progressive update",
			strategy: "rolling",
			kind: "full_auto",
			step_percentage: 10,
			target_configuration: {
				image: "registry.cloudflare.com/some-account-id/hello:world",
				network: "unsafe_network_value",
			},
		});

		await runWrangler("deploy index.js");

		expect(std.err).toMatchInlineSnapshot(`""`);
	});
});

// Docker mock factory
function createDockerMockChain(
	expect: ExpectStatic,
	containerName: string,
	tag: string,
	dockerfilePath?: string,
	buildContext?: string,
	registry = getCloudflareContainerRegistry()
) {
	const localTag = TEST_CONTAINER_BUILD_TAG;
	const mocks = [
		mockDockerInfo(expect),
		mockDockerBuild(
			expect,
			containerName,
			localTag,
			dockerfilePath || "FROM scratch",
			buildContext || process.cwd()
		),
		mockDockerImageInspectDigests(expect, containerName, localTag),
		mockDockerImageInspectSize(expect, containerName, localTag),
		mockDockerLogin(expect, "mockpassword"),
		// Default manifest inspect output is invalid JSON, so Dockerfile deploy tests exercise
		// the push path before using the post-push RepoDigests lookup.
		mockDockerTag(
			expect,
			containerName,
			"some-account-id/" + containerName,
			localTag,
			tag,
			registry
		),
		mockDockerPush(expect, "some-account-id/" + containerName, tag, registry),
		mockDockerImageInspectDigestsForImage(
			expect,
			`${registry}/some-account-id/${containerName}:${tag}`,
			`${registry}/some-account-id/${containerName}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
		),
		mockDockerImageDelete(expect, containerName, localTag),
	];

	return mocks;
}

function setupDockerMocks(
	expect: ExpectStatic,
	containerName: string,
	tag: string,
	dockerfilePath?: string,
	buildContext?: string,
	registry?: string
) {
	const mocks = createDockerMockChain(
		expect,
		containerName,
		tag,
		dockerfilePath,
		buildContext,
		registry
	);

	// Clear any existing mock state
	vi.mocked(spawn).mockReset();

	vi.mocked(spawn)
		.mockImplementationOnce(mocks[0])
		.mockImplementationOnce(mocks[1])
		.mockImplementationOnce(mocks[2])
		.mockImplementationOnce(mocks[3])
		.mockImplementationOnce(mocks[4])
		.mockImplementationOnce(mocks[5])
		.mockImplementationOnce(mocks[6])
		.mockImplementationOnce(mocks[7])
		.mockImplementationOnce(mocks[8]);
	// Default mock for execFileSync to handle docker verification and other calls
	vi.mocked(execFileSync).mockImplementation(
		(_file: string, args?: readonly string[]) => {
			if (args && args[0] === "manifest") {
				return "i promise I am an unsuccessful docker manifest call";
			}
			return "";
		}
	);
}

function expectDockerSpawnWith(args: string[]) {
	const calls = vi.mocked(spawn).mock.calls;
	const match = calls.find(([, actualArgs]) => {
		return JSON.stringify(actualArgs) === JSON.stringify(args);
	});
	if (!match) {
		throw new Error(
			`Expected Docker spawn to be called with ${JSON.stringify(args)}, got ${JSON.stringify(
				calls.map(([, actualArgs]) => actualArgs)
			)}`
		);
	}
}

// Common test setup
function setupCommonMocks() {
	msw.use(
		http.get("*/applications/:id", () =>
			HttpResponse.json(
				createFetchResult(null, false, [
					{ code: 1000, message: "Application not found" },
				]),
				{ status: 404 }
			)
		)
	);
	msw.use(...mswSuccessDeploymentScriptMetadata);
	msw.use(...mswListNewDeploymentsLatestFull);
	msw.use(
		http.get(
			`*/accounts/:accountId/workers/scripts/:scriptName/secrets`,
			() => HttpResponse.json(createFetchResult([])),
			{ once: false }
		)
	);
	mockSubDomainRequest();
	mockLegacyScriptData({
		script: { id: "test-name", migration_tag: "v1" },
	});
	mockContainersAccount();
	mockUploadWorkerRequest({
		expectedBindings: [
			{
				class_name: "ExampleDurableObject",
				name: "EXAMPLE_DO_BINDING",
				type: "durable_object_namespace",
			},
		],
		useOldUploadApi: true,
		expectedContainers: [
			{ name: "my-container", class_name: "ExampleDurableObject" },
		],
	});
}

const DEFAULT_DURABLE_OBJECTS = {
	durable_objects: {
		bindings: [
			{
				name: "EXAMPLE_DO_BINDING",
				class_name: "ExampleDurableObject",
			},
		],
	},
	migrations: [{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] }],
};

const DEFAULT_CONTAINER_FROM_REGISTRY = {
	name: "my-container",
	max_instances: 10,
	class_name: "ExampleDurableObject",
	image: "registry.cloudflare.com/hello:world",
};
const DEFAULT_CONTAINER_FROM_DOCKERFILE = {
	name: "my-container",
	max_instances: 10,
	class_name: "ExampleDurableObject",
	image: "./Dockerfile",
};

const defaultDOBinding = {
	type: "durable_object_namespace",
	namespace_id: "1",
	class_name: "ExampleDurableObject",
};

function expectedDurableObjectApplicationRequest(
	name: string,
	namespaceId: string
): CreateDurableObjectApplicationRequest {
	return {
		name,
		scheduling_policy: SchedulingPolicy.DURABLE_OBJECT,
		durable_objects: { namespace_id: namespaceId },
	};
}

function mockGetVersion(
	versionId: string,
	bindings: Record<string, unknown>[] = [defaultDOBinding],
	containers?: {
		name?: string;
		class_name?: string;
		images?: Record<string, string>;
	}[]
) {
	msw.use(
		http.get(
			"*/accounts/:accountId/workers/scripts/:scriptName/versions/:versionId",
			async ({ params }) => {
				assert(params.versionId === versionId);
				return HttpResponse.json(
					createFetchResult({
						id: versionId,
						metadata: {},
						number: 2,
						resources: {
							bindings,
							script_runtime: {
								containers,
							},
						},
					})
				);
			}
		)
	);
}

function mockGetVersionNotFoundOnce(
	versionId: string,
	bindings = [defaultDOBinding]
) {
	let requestCount = 0;
	msw.use(
		http.get(
			`*/accounts/:accountId/workers/scripts/:scriptName/versions/${versionId}`,
			async () => {
				requestCount++;
				if (requestCount === 1) {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{
								code: 100146,
								message:
									"The requested Worker version could not be found, please check the ID being passed and try again.",
							},
						]),
						{ status: 404 }
					);
				}

				return HttpResponse.json(
					createFetchResult({
						id: versionId,
						metadata: {},
						number: 2,
						resources: {
							bindings,
						},
					})
				);
			},
			{ once: false }
		)
	);
}

function defaultChildProcess() {
	return {
		stderr: Buffer.from([]),
		stdout: Buffer.from("i promise I am a successful process"),
		on: function (reason: string, cbPassed: (code: number) => unknown) {
			if (reason === "close") {
				cbPassed(0);
			}

			return this;
		},
	} as unknown as ChildProcess;
}

function mockCreateApplication(
	expect: ExpectStatic,
	expected?: Partial<Application>
) {
	msw.use(
		http.post("*/applications", async ({ request }) => {
			const json = await request.json();
			if (expected !== undefined) {
				expect(json).toMatchObject(expected);
			}

			return HttpResponse.json({ success: true, result: json });
		})
	);
}

function mockModifyApplication(
	expect: ExpectStatic,
	expected?: Partial<Application>
) {
	msw.use(
		http.patch("*/applications/:id", async ({ request }) => {
			const json = await request.json();
			if (expected !== undefined) {
				expect(json).toMatchObject(expected);
			}
			expect((json as CreateApplicationRequest).name).toBeUndefined();
			return HttpResponse.json({
				success: true,
				result: {
					id: "abc",
					name: "my-container",
					...(json as Record<string, unknown>),
				},
			});
		})
	);
}

function mockTrackApplicationModification() {
	const modifySpy = vi.fn();
	msw.use(
		http.patch("*/applications/:id", async ({ request }) => {
			modifySpy(await request.json());
			return HttpResponse.json({
				success: true,
				result: {
					id: "abc",
					name: "my-container",
				},
			});
		})
	);
	return modifySpy;
}

function mockCreateApplicationRollout(
	expect: ExpectStatic,
	expected?: Record<string, unknown>
) {
	msw.use(
		http.post("*/applications/:id/rollouts", async ({ request }) => {
			const json = await request.json();
			if (expected !== undefined) {
				expect(json).toMatchObject(expected);
			}
			return HttpResponse.json({
				success: true,
				result: {
					id: "rollout-123",
					status: "pending",
					...(json as Record<string, unknown>),
				},
			});
		})
	);
}

function mockTrackApplicationRollout() {
	const rolloutSpy = vi.fn();
	msw.use(
		http.post("*/applications/:id/rollouts", async ({ request }) => {
			rolloutSpy(await request.json());
			return HttpResponse.json({
				success: true,
				result: {
					id: "rollout-123",
					status: "pending",
				},
			});
		})
	);
	return rolloutSpy;
}

function mockGenerateImageRegistryCredentials(
	expect: ExpectStatic,
	registry = getCloudflareContainerRegistry()
) {
	msw.use(
		http.post(
			`*/registries/${registry}/credentials`,
			async ({ request }) => {
				const json =
					(await request.json()) as ImageRegistryCredentialsConfiguration;
				expect(json.permissions).toEqual(["push", "pull"]);

				return HttpResponse.json({
					success: true,
					result: {
						account_id: "some-account-id",
						registry_host: registry,
						username: "v1",
						password: "mockpassword",
					} as AccountRegistryToken,
				});
			},
			{ once: true }
		)
	);
}
function mockGetApplications(applications: Application[]) {
	msw.use(
		http.get("*/applications", async () => {
			return HttpResponse.json({ success: true, result: applications });
		})
	);
}

function mockListDurableObjects(
	durableObjects: Array<{
		id: string;
		name: string;
		script: string;
		class: string;
		preview?: { id: string; slug: string; name: string };
		dispatch_namespace?: string;
	}>
) {
	msw.use(
		http.get(
			"*/accounts/:accountId/workers/durable_objects/namespaces",
			async () => {
				return HttpResponse.json(createFetchResult(durableObjects));
			}
		)
	);
}

function mockDockerInfo(expect: ExpectStatic) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual(["info"]);
		return defaultChildProcess();
	};
}

function mockDockerBuild(
	expect: ExpectStatic,
	containerName: string,
	tag: string,
	expectedDockerfile: string,
	buildContext: string,
	buildVars: Record<string, string> = {}
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual([
			"build",
			"--load",
			"-t",
			`${containerName}:${tag}`,
			"--platform",
			"linux/amd64",
			"--provenance=false",
			...Object.entries(buildVars).flatMap(([key, value]) => [
				"--build-arg",
				`${key}=${value}`,
			]),
			"-f",
			"-",
			buildContext,
		]);

		let dockerfile = "";
		const readable = new Writable({
			write(chunk) {
				dockerfile += chunk;
			},
			final() {},
		});
		return {
			pid: -1,
			error: undefined,
			stderr: Buffer.from([]),
			stdout: Buffer.from("i promise I am a successful docker build"),
			stdin: readable,
			status: 0,
			signal: null,
			output: [null],
			on: (reason: string, cbPassed: (code: number) => unknown) => {
				if (reason === "exit") {
					expect(dockerfile).toEqual(expectedDockerfile);
					cbPassed(0);
				}
			},
		} as unknown as ChildProcess;
	};
}

function mockDockerImageInspectDigests(
	expect: ExpectStatic,
	containerName: string,
	tag: string
) {
	return mockDockerImageInspectDigestsForImage(
		expect,
		`${containerName}:${tag}`,
		`${getCloudflareContainerRegistry()}/${containerName}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
	);
}

function mockDockerImageInspectDigestsForImage(
	expect: ExpectStatic,
	imageTag: string,
	repoDigest: string
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual([
			"image",
			"inspect",
			imageTag,
			"--format",
			"{{ json .RepoDigests }}",
		]);

		const stdout = new PassThrough();
		const stderr = new PassThrough();

		const child = {
			stdout,
			stderr,
			on(event: string, cb: (code: number) => void) {
				if (event === "close") {
					setImmediate(() => cb(0));
				}
				return this;
			},
		};

		setImmediate(() => {
			stdout.emit("data", `["${repoDigest}"]`);
		});

		return child as unknown as ChildProcess;
	};
}

function mockDockerImageInspectDigestsWithRepoDigest(
	expect: ExpectStatic,
	containerName: string,
	tag: string,
	_repoTag = tag
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual([
			"image",
			"inspect",
			`${containerName}:${tag}`,
			"--format",
			"{{ json .RepoDigests }}",
		]);

		const stdout = new PassThrough();
		const stderr = new PassThrough();

		const child = {
			stdout,
			stderr,
			on(event: string, cb: (code: number) => void) {
				if (event === "close") {
					setImmediate(() => cb(0));
				}
				return this;
			},
		};

		setImmediate(() => {
			// Include account-id in the digest to match the managed registry format
			stdout.emit(
				"data",
				`["${getCloudflareContainerRegistry()}/some-account-id/${containerName}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]`
			);
		});

		return child as unknown as ChildProcess;
	};
}

function mockDockerImageInspectSize(
	expect: ExpectStatic,
	containerName: string,
	tag: string
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual([
			"image",
			"inspect",
			`${containerName}:${tag}`,
			"--format",
			"{{ .Size }} {{ len .RootFS.Layers }}",
		]);

		const stdout = new PassThrough();
		const stderr = new PassThrough();

		const child = {
			stdout,
			stderr,
			on(event: string, cb: (code: number) => void) {
				if (event === "close") {
					setImmediate(() => cb(0));
				}
				return this;
			},
		};

		setImmediate(() => {
			stdout.emit("data", "123456 4");
		});

		return child as unknown as ChildProcess;
	};
}

function mockDockerImageDelete(
	expect: ExpectStatic,
	containerName: string,
	tag: string
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual(["image", "rm", `${containerName}:${tag}`]);
		return defaultChildProcess();
	};
}

function mockDockerLogin(expect: ExpectStatic, expectedPassword: string) {
	return (cmd: string, _args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		let password = "";
		const readable = new Writable({
			write(chunk) {
				password += chunk;
			},
			final() {},
		});
		return {
			stdout: Buffer.from("i promise I am a successful docker login"),
			stdin: readable,
			on: function (reason: string, cbPassed: (code: number) => unknown) {
				if (reason === "close") {
					expect(password).toEqual(expectedPassword);
					cbPassed(0);
				}
				return this;
			},
		} as unknown as ChildProcess;
	};
}

function mockDockerPush(
	expect: ExpectStatic,
	containerName: string,
	tag: string,
	registry = getCloudflareContainerRegistry()
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual(["push", `${registry}/${containerName}:${tag}`]);
		return defaultChildProcess();
	};
}

function mockDockerTag(
	expect: ExpectStatic,
	from: string,
	to: string,
	fromTag: string,
	toTag: string = fromTag,
	registry = getCloudflareContainerRegistry()
) {
	return (cmd: string, args: readonly string[]) => {
		expect(cmd).toBe("/usr/bin/docker");
		expect(args).toEqual([
			"tag",
			`${from}:${fromTag}`,
			`${registry}/${to}:${toTag}`,
		]);
		return defaultChildProcess();
	};
}
