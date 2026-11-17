import path from "node:path";
import {
	ContainerConfigSchema,
	WorkerConfigSchema,
	BuildOutputContainerConfigSchema,
} from "@cloudflare/config";
import { describe, test } from "vitest";
import {
	createContainerDevPlanForCfConfig,
	createContainerPreviewPlanForCfConfig,
	createMiniflareExports,
} from "../src/dev-options";

describe("createContainerDevPlanForCfConfig", () => {
	test("plans standard and named Container images from input config", ({
		expect,
	}) => {
		const root = path.resolve("project");
		const standard = ContainerConfigSchema.parse({
			name: "standard",
			image: {
				dockerfile: "./containers/Dockerfile",
				buildContext: "./context",
				buildVars: { VERSION: "1" },
			},
		});
		const managed = ContainerConfigSchema.parse({
			name: "managed",
			schedulingPolicy: "durable-object",
			images: {
				api: { reference: "docker.io/example/api:latest" },
				worker: { dockerfile: "./worker.Dockerfile" },
			},
		});

		const plan = createContainerDevPlanForCfConfig({
			containers: [standard, managed],
			exports: {
				StandardDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "standard",
				},
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
			root,
			containerBuildId: "build-123",
		});

		expect(plan?.containerOptions[0]).toEqual({
			class_name: "StandardDO",
			image_tag: "cloudflare-dev/standarddo:build-123",
			dockerfile: path.join(root, "containers/Dockerfile"),
			image_build_context: path.join(root, "context"),
			image_vars: { VERSION: "1" },
		});
		const namedOptions = plan?.containerOptions.slice(1) ?? [];
		expect(namedOptions).toHaveLength(2);
		expect(namedOptions[0]).toMatchObject({
			class_name: "ManagedDO",
			image_name: "api",
			image_uri: "docker.io/example/api:latest",
		});
		expect(namedOptions[1]).toMatchObject({
			class_name: "ManagedDO",
			image_name: "worker",
			dockerfile: path.join(root, "worker.Dockerfile"),
			image_build_context: root,
		});
		expect(plan?.containerRuntimeOptions.get("StandardDO")).toEqual({
			imageName: "cloudflare-dev/standarddo:build-123",
		});
		expect(plan?.containerRuntimeOptions.get("ManagedDO")).toEqual({
			images: namedOptions.map((option) => ({
				name: option.image_name,
				image: option.image_tag,
			})),
		});
	});

	test("pulls an image without a registry host from its first jurisdiction's registry", ({
		expect,
	}) => {
		const reference = `account/api@sha256:${"a".repeat(64)}`;
		const plan = createContainerDevPlanForCfConfig({
			containers: [
				ContainerConfigSchema.parse({
					name: "managed",
					schedulingPolicy: "durable-object",
					images: {
						api: { reference, jurisdictions: ["fedramp", "retail"] },
					},
				}),
			],
			exports: {
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
			root: "/project",
			containerBuildId: "build-123",
			complianceRegion: "public",
		});

		expect(plan?.containerOptions).toMatchObject([
			{
				image_name: "api",
				image_uri: `frm.registry.cloudflare.com/${reference}`,
			},
		]);
	});

	test("does not require a build ID for an empty named-image Container", ({
		expect,
	}) => {
		const plan = createContainerDevPlanForCfConfig({
			containers: [
				ContainerConfigSchema.parse({
					name: "managed",
					schedulingPolicy: "durable-object",
				}),
			],
			exports: {
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
			root: "/project",
		});

		expect(plan?.containerOptions).toEqual([]);
		expect(plan?.containerRuntimeOptions.get("ManagedDO")).toEqual({});
	});

	test("rejects missing and duplicate Container definitions", ({ expect }) => {
		expect(() =>
			createContainerDevPlanForCfConfig({
				containers: [],
				exports: {
					ContainerDO: {
						type: "durable-object",
						storage: "sqlite",
						container: "missing",
					},
				},
				root: "/project",
			})
		).toThrow('Expected Container "missing"');

		const container = ContainerConfigSchema.parse({
			name: "duplicate",
			image: { reference: "docker.io/example:latest" },
		});
		expect(() =>
			createContainerDevPlanForCfConfig({
				containers: [container, container],
				exports: {},
				root: "/project",
			})
		).toThrow('Duplicate Container name "duplicate"');
	});
});

describe("createContainerPreviewPlanForCfConfig", () => {
	test("passes remote and local references directly to the runtime", ({
		expect,
	}) => {
		const plan = createContainerPreviewPlanForCfConfig({
			containers: [
				BuildOutputContainerConfigSchema.parse({
					name: "standard",
					image: { localReference: "cloudflare-build/project/app:123" },
				}),
				BuildOutputContainerConfigSchema.parse({
					name: "managed",
					schedulingPolicy: "durable-object",
					images: {
						api: { reference: "registry.example.com/api@sha256:abc" },
						worker: { localReference: "cloudflare-build/project/worker:123" },
					},
				}),
			],
			exports: {
				StandardDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "standard",
				},
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
		});

		expect(plan?.containerRuntimeOptions).toEqual(
			new Map([
				["StandardDO", { imageName: "cloudflare-build/project/app:123" }],
				[
					"ManagedDO",
					{
						images: [
							{
								name: "api",
								image: "registry.example.com/api@sha256:abc",
							},
							{
								name: "worker",
								image: "cloudflare-build/project/worker:123",
							},
						],
					},
				],
			])
		);
		expect(plan?.containerOptions).toEqual([
			{
				class_name: "ManagedDO",
				image_name: "api",
				image_uri: "registry.example.com/api@sha256:abc",
				image_tag: "registry.example.com/api@sha256:abc",
			},
		]);
	});

	test("runs an image in another registry from its first jurisdiction's registry", ({
		expect,
	}) => {
		const imagePath = `account/api@sha256:${"a".repeat(64)}`;
		const pullableReference = `eu.registry.cloudflare.com/${imagePath}`;
		const plan = createContainerPreviewPlanForCfConfig({
			containers: [
				BuildOutputContainerConfigSchema.parse({
					name: "managed",
					schedulingPolicy: "durable-object",
					images: {
						api: {
							reference: `registry.cloudflare.com/${imagePath}`,
							jurisdictions: ["eu"],
						},
					},
				}),
			],
			exports: {
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
		});

		expect(plan?.containerOptions).toEqual([
			{
				class_name: "ManagedDO",
				image_name: "api",
				image_uri: pullableReference,
				image_tag: pullableReference,
			},
		]);
	});

	test("runs an image without a registry host from its first jurisdiction's registry", ({
		expect,
	}) => {
		const reference = `account/api@sha256:${"a".repeat(64)}`;
		const pullableReference = `us.registry.cloudflare.com/${reference}`;
		const plan = createContainerPreviewPlanForCfConfig({
			containers: [
				BuildOutputContainerConfigSchema.parse({
					name: "managed",
					schedulingPolicy: "durable-object",
					images: { api: { reference, jurisdictions: ["us", "eu"] } },
				}),
			],
			exports: {
				ManagedDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "managed",
				},
			},
		});

		expect(plan?.containerRuntimeOptions.get("ManagedDO")).toEqual({
			images: [{ name: "api", image: pullableReference }],
		});
		expect(plan?.containerOptions).toEqual([
			{
				class_name: "ManagedDO",
				image_name: "api",
				image_uri: pullableReference,
				image_tag: pullableReference,
			},
		]);
	});

	test("returns undefined when no Worker export references a Container", ({
		expect,
	}) => {
		expect(
			createContainerPreviewPlanForCfConfig({
				containers: [],
				exports: {},
			})
		).toBeUndefined();
	});
});

describe("createMiniflareExports", () => {
	test("replaces Container names with runtime image metadata", ({ expect }) => {
		const worker = WorkerConfigSchema.parse({
			name: "worker",
			compatibilityDate: "2024-12-30",
			exports: {
				ContainerDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "api",
				},
				RegularDO: {
					type: "durable-object",
					storage: "sqlite",
				},
			},
		});

		const exports = createMiniflareExports({
			exports: worker.exports,
			containerRuntimeOptions: new Map([
				["ContainerDO", { imageName: "cloudflare-dev/containerdo:123" }],
			]),
		});

		expect(exports).toEqual({
			ContainerDO: {
				type: "durable-object",
				storage: "sqlite",
				container: { imageName: "cloudflare-dev/containerdo:123" },
			},
			RegularDO: {
				type: "durable-object",
				storage: "sqlite",
				container: undefined,
			},
		});
	});

	test("rejects Container exports without a runtime plan", ({ expect }) => {
		expect(() =>
			createMiniflareExports({
				exports: {
					ContainerDO: {
						type: "durable-object",
						storage: "sqlite",
						container: "missing",
					},
				},
				containerRuntimeOptions: undefined,
			})
		).toThrow("Expected runtime options");
	});

	test("drops Containers when local Containers are disabled", ({ expect }) => {
		const exports = createMiniflareExports({
			exports: {
				ContainerDO: {
					type: "durable-object",
					storage: "sqlite",
					container: "api",
				},
			},
			containerRuntimeOptions: undefined,
			enableContainers: false,
		});

		expect(exports).toEqual({
			ContainerDO: {
				type: "durable-object",
				storage: "sqlite",
				container: undefined,
			},
		});
	});
});
