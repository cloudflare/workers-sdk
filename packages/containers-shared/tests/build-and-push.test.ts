import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { removeDirSync } from "@cloudflare/workers-utils";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import {
	AccountService,
	ApplicationsService,
	buildCommand,
	cleanupBuiltImages,
	buildContainerImages,
	deployContainers,
	getCloudflareContainerRegistry,
	getContainerImageTag,
	ImageRegistriesService,
	initContainersSharedContext,
	InstanceType,
	pushBuiltContainerImage,
	pushCommand,
	pushImageIfChanged,
	SchedulingPolicy,
} from "../index";
import type { BuiltContainerImage, BuiltImage } from "../src/build";
import type { CompleteAccountCustomer } from "../src/client";
import type { ContainerNormalizedConfig } from "../src/types";
import type {
	FetchPagedListResultFetcher,
	FetchResultFetcher,
	Logger,
} from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

vi.mock("node:child_process");

const dockerfile = "FROM node:22\n";
const TEST_LOCAL_TAG = "test-app:wrangler-11111111-1111-4111-8111-111111111111";

const logger: Logger = {
	debug: vi.fn(),
	log: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
};

const account = {
	external_account_id: "some-account-id",
	limits: {
		vcpu_per_deployment: 1,
		memory_mib_per_deployment: 1024,
		disk_mb_per_deployment: 4000,
	},
} as CompleteAccountCustomer;

const registryCredentials = {
	account_id: "some-account-id",
	username: "username",
	password: "password",
	registry_host: getCloudflareContainerRegistry(),
};

const dockerfileContainer = {
	name: "test-app",
	class_name: "ExampleDurableObject",
	dockerfile: "/tmp/Dockerfile",
	image_build_context: "/tmp",
	max_instances: 10,
	scheduling_policy: SchedulingPolicy.DEFAULT,
	rollout_step_percentage: [100],
	rollout_kind: "full_auto",
	rollout_active_grace_period: 0,
	instance_type: InstanceType.DEV,
	constraints: {},
	observability: { logs_enabled: true },
} satisfies ContainerNormalizedConfig;

let inspectOutputs: string[];
let tempDirs: string[];
let fetchResultMock: FetchResultFetcher;

function createBuildArgs() {
	const dir = mkdtempSync(join(tmpdir(), "containers-shared-build-"));
	const pathToDockerfile = join(dir, "Dockerfile");
	writeFileSync(pathToDockerfile, dockerfile);
	return {
		dir,
		args: {
			tag: "test-app:tag",
			pathToDockerfile,
			buildContext: dir,
		},
	};
}

function createFakeChildProcess(args: string[], exitCode = 0): ChildProcess {
	const child = new EventEmitter() as ChildProcess;
	const stdout = new EventEmitter();
	const stderr = new EventEmitter();
	const stdin = new Writable({
		write(_chunk, _encoding, callback) {
			callback();
		},
	});

	Object.assign(child, {
		pid: 1234,
		stdout,
		stderr,
		stdin,
		unref: vi.fn(),
		kill: vi.fn(),
	});

	process.nextTick(() => {
		if (args[0] === "image" && args[1] === "inspect") {
			stdout.emit("data", inspectOutputs.shift() ?? "");
		}
		child.emit("exit", exitCode);
		child.emit("close", exitCode);
	});

	return child;
}

function mockDockerProcesses() {
	vi.mocked(spawn).mockImplementation((_dockerPath, args) =>
		createFakeChildProcess(Array.from(args ?? []))
	);
}

function expectSpawnWith(args: string[]) {
	const calls = vi.mocked(spawn).mock.calls;
	const match = calls.find(([, actualArgs]) => {
		return JSON.stringify(actualArgs) === JSON.stringify(args);
	});
	if (!match) {
		throw new Error(
			`Expected spawn to be called with ${JSON.stringify(args)}, got ${JSON.stringify(
				calls.map(([, actualArgs]) => actualArgs)
			)}`
		);
	}
}

function expectSpawnCommandWith(dockerPath: string, args: string[]) {
	const calls = vi.mocked(spawn).mock.calls;
	const match = calls.find(([actualDockerPath, actualArgs]) => {
		return (
			actualDockerPath === dockerPath &&
			JSON.stringify(actualArgs) === JSON.stringify(args)
		);
	});
	if (!match) {
		throw new Error(
			`Expected spawn to be called with ${dockerPath} ${JSON.stringify(
				args
			)}, got ${JSON.stringify(
				calls.map(([actualDockerPath, actualArgs]) => [
					actualDockerPath,
					actualArgs,
				])
			)}`
		);
	}
}

function expectNoSpawnWith(args: string[]) {
	const calls = vi.mocked(spawn).mock.calls;
	const match = calls.find(([, actualArgs]) => {
		return JSON.stringify(actualArgs) === JSON.stringify(args);
	});
	if (match) {
		throw new Error(
			`Expected spawn not to be called with ${JSON.stringify(args)}`
		);
	}
}

describe("buildCommand", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		tempDirs = [];
		inspectOutputs = [
			"[]",
			"53387881 2",
			'["registry.cloudflare.com/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
		];
		mockDockerProcesses();
		vi.mocked(execFileSync).mockReturnValue(
			'{"Descriptor":{"digest":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}'
		);
		vi.spyOn(AccountService, "getMe").mockResolvedValue(account);
		vi.spyOn(
			ImageRegistriesService,
			"generateImageRegistryCredentials"
		).mockResolvedValue(registryCredentials);
		fetchResultMock = vi.fn(
			async <ResponseType>(
				_config: Parameters<FetchResultFetcher>[0],
				path: string
			) => {
				if (path === "/accounts/some-account-id/containers/me") {
					return account as ResponseType;
				}
				throw new Error(`Unexpected fetchResult path: ${path}`);
			}
		) as FetchResultFetcher;
		initContainersSharedContext({
			logger,
			fetchResult: fetchResultMock,
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		for (const dir of tempDirs) {
			removeDirSync(dir);
		}
	});

	it("builds without pushing when push is false", async ({ expect }) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: args.tag,
				pathToDocker: "docker",
				push: false,
			})
		).resolves.toBeUndefined();

		expectSpawnWith([
			"build",
			"--load",
			"-t",
			"test-app:tag",
			"--platform",
			"linux/amd64",
			"--provenance=false",
			"-f",
			"-",
			dir,
		]);
	});

	it("allows opting into zstd compression", async () => {
		vi.stubEnv("WRANGLER_CONTAINER_IMAGE_COMPRESSION", "zstd");
		vi.mocked(execFileSync).mockReturnValueOnce(
			'[["driver-type","io.containerd.snapshotter.v1"]]'
		);
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);

		await buildCommand({
			PATH: dir,
			tag: args.tag,
			pathToDocker: "docker",
			push: false,
		});
		expectSpawnWith([
			"build",
			"--output",
			"type=docker,oci-mediatypes=true,compression=zstd,compression-level=3,force-compression=true",
			"-t",
			"test-app:tag",
			"--platform",
			"linux/amd64",
			"--provenance=false",
			"-f",
			"-",
			dir,
		]);
	});

	it("rejects zstd compression with Docker's classic image store", async ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_CONTAINER_IMAGE_COMPRESSION", "zstd");
		vi.mocked(execFileSync).mockReturnValueOnce('[["driver-type","overlay2"]]');
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: args.tag,
				pathToDocker: "docker",
				push: false,
			})
		).rejects.toThrow(
			"Zstd compression requires Docker's containerd image store. Enable the containerd image store or unset WRANGLER_CONTAINER_IMAGE_COMPRESSION."
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("tags and pushes new images, returning the pushed digest", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: args.tag,
				pathToDocker: "docker",
				push: true,
			})
		).resolves.toBeUndefined();

		expectSpawnWith([
			"image",
			"inspect",
			"test-app:tag",
			"--format",
			"{{ json .RepoDigests }}",
		]);
		expectSpawnWith([
			"image",
			"inspect",
			"test-app:tag",
			"--format",
			"{{ .Size }} {{ len .RootFS.Layers }}",
		]);
		expect(
			ImageRegistriesService.generateImageRegistryCredentials
		).toHaveBeenCalledWith(getCloudflareContainerRegistry(), {
			expiration_minutes: 15,
			permissions: ["push", "pull"],
		});
		expectSpawnWith([
			"tag",
			"test-app:tag",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
		expectSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it("logs into and pushes to a jurisdictional registry when targetTag specifies one", async ({
		expect,
	}) => {
		const digest =
			"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
		inspectOutputs = [
			"[]",
			"53387881 2",
			`["us.registry.cloudflare.com/some-account-id/test-app@${digest}"]`,
		];

		const result = await pushImageIfChanged({
			pathToDocker: "docker",
			sourceTag: "local-app:tag",
			targetTag: "us.registry.cloudflare.com/test-app:tag",
			accountId: "some-account-id",
			containerConfig: dockerfileContainer,
		});

		expect(
			ImageRegistriesService.generateImageRegistryCredentials
		).toHaveBeenCalledWith("us.registry.cloudflare.com", {
			expiration_minutes: 15,
			permissions: ["push", "pull"],
		});
		expectSpawnWith([
			"tag",
			"local-app:tag",
			"us.registry.cloudflare.com/some-account-id/test-app:tag",
		]);
		expectSpawnWith([
			"push",
			"us.registry.cloudflare.com/some-account-id/test-app:tag",
		]);
		expect(result).toEqual({
			remoteDigest: `us.registry.cloudflare.com/some-account-id/test-app@${digest}`,
		});
	});

	it.for([0, 1])(
		"only cleans the source tag after a successful push (exit code %s)",
		async (exitCode, { expect }) => {
			vi.mocked(spawn).mockImplementation((_dockerPath, args) =>
				createFakeChildProcess(
					Array.from(args ?? []),
					args?.[0] === "push" ? exitCode : 0
				)
			);
			const push = pushImageIfChanged({
				pathToDocker: "docker",
				sourceTag: "test-app:tag",
				targetTag: "test-app:tag",
				accountId: "some-account-id",
				containerConfig: dockerfileContainer,
				cleanupSourceTag: true,
			});

			if (exitCode === 0) {
				await expect(push).resolves.toHaveProperty("remoteDigest");
				expectSpawnWith(["image", "rm", "test-app:tag"]);
				const commands = vi.mocked(spawn).mock.calls.map(([, args]) => args);
				expect(commands.findIndex((args) => args?.[0] === "push")).toBeLessThan(
					commands.findIndex(
						(args) => args?.[0] === "image" && args[1] === "rm"
					)
				);
			} else {
				await expect(push).rejects.toThrow(
					"Docker command exited with code: 1"
				);
				expectNoSpawnWith(["image", "rm", "test-app:tag"]);
			}
		}
	);

	it("skips pushing when the remote digest already exists", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		inspectOutputs = [
			'["registry.cloudflare.com/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
			"53387881 2",
		];
		vi.mocked(execFileSync).mockReturnValue(
			'{"Descriptor":{"digest":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}'
		);

		await expect(
			buildCommand({
				PATH: dir,
				tag: args.tag,
				pathToDocker: "docker",
				push: true,
			})
		).resolves.toBeUndefined();

		expectSpawnWith(["image", "rm", "test-app:tag"]);
		expectNoSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it("preserves a reusable Build Output image tag across uploads", async ({
		expect,
	}) => {
		const digest =
			"registry.cloudflare.com/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
		inspectOutputs = [
			"[]",
			"53387881 2",
			`["${digest}"]`,
			`["${digest}"]`,
			"53387881 2",
		];
		vi.mocked(execFileSync).mockReturnValue(
			'{"Descriptor":{"digest":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}'
		);

		for (let attempt = 0; attempt < 2; attempt++) {
			await expect(
				pushImageIfChanged({
					pathToDocker: "docker",
					sourceTag: "test-app:tag",
					targetTag: "test-app:tag",
					accountId: "some-account-id",
					containerConfig: dockerfileContainer,
					cleanupSourceTag: false,
				})
			).resolves.toEqual({
				remoteDigest: `${getCloudflareContainerRegistry()}/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
			});
		}

		expectNoSpawnWith(["image", "rm", "test-app:tag"]);
		expect(
			vi.mocked(spawn).mock.calls.filter(([, args]) => args?.[0] === "push")
		).toHaveLength(1);
	});

	it("validates a local image against its container disk limit", async ({
		expect,
	}) => {
		inspectOutputs = ["[]", "2200000000 2"];

		await expect(
			pushImageIfChanged({
				pathToDocker: "docker",
				sourceTag: "test-app:tag",
				targetTag: "test-app:tag",
				accountId: "some-account-id",
				containerConfig: dockerfileContainer,
				cleanupSourceTag: false,
			})
		).rejects.toThrow(/Image too large/);
		expectNoSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it("uses docker manifest inspect when pushed image inspect has no digest", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		inspectOutputs = ["[]", "53387881 2", ""];

		await expect(
			buildCommand({
				PATH: dir,
				tag: args.tag,
				pathToDocker: "docker",
				push: true,
			})
		).resolves.toBeUndefined();
		expect(execFileSync).toHaveBeenCalledWith(
			"docker",
			[
				"manifest",
				"inspect",
				"-v",
				`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
			],
			{ encoding: "utf8", stdio: "pipe" }
		);
	});
});

describe("deploy container image build and push", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		tempDirs = [];
		inspectOutputs = [
			"[]",
			"53387881 2",
			'["registry.cloudflare.com/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
		];
		mockDockerProcesses();
		vi.spyOn(crypto, "randomUUID").mockReturnValue(
			"11111111-1111-4111-8111-111111111111"
		);
		vi.spyOn(AccountService, "getMe").mockResolvedValue(account);
		vi.spyOn(
			ImageRegistriesService,
			"generateImageRegistryCredentials"
		).mockResolvedValue(registryCredentials);
		fetchResultMock = vi.fn(
			async <ResponseType>(
				_config: Parameters<FetchResultFetcher>[0],
				path: string
			) => {
				if (path === "/accounts/some-account-id/containers/me") {
					return account as ResponseType;
				}
				throw new Error(`Unexpected fetchResult path: ${path}`);
			}
		) as FetchResultFetcher;
		initContainersSharedContext({
			logger,
			fetchResult: fetchResultMock,
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("builds Dockerfile containers and pairs each build with the original config", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		const container = {
			...dockerfileContainer,
			dockerfile: args.pathToDockerfile,
			image_build_context: dir,
		};
		const imageUriContainer = {
			...dockerfileContainer,
			dockerfile: undefined,
			image_build_context: undefined,
			image_uri: "registry.cloudflare.com/some-account-id/test-app:tag",
		} as unknown as ContainerNormalizedConfig;
		delete (imageUriContainer as Record<string, unknown>).dockerfile;
		delete (imageUriContainer as Record<string, unknown>).image_build_context;

		await expect(
			buildContainerImages([container, imageUriContainer], "docker", false)
		).resolves.toStrictEqual([
			{
				container,
				localTag: TEST_LOCAL_TAG,
			},
		]);
	});

	it("keeps the internal image tag stable", async ({ expect }) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		const container = {
			...dockerfileContainer,
			dockerfile: args.pathToDockerfile,
			image_build_context: dir,
		};

		await expect(
			buildContainerImages([container], "docker", false)
		).resolves.toStrictEqual([
			{
				container,
				localTag: TEST_LOCAL_TAG,
			},
		]);
	});

	it("lowercases Docker image repository names for local and canonical tags", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		const container = {
			...dockerfileContainer,
			name: "Test-App",
			dockerfile: args.pathToDockerfile,
			image_build_context: dir,
		};

		await expect(
			buildContainerImages([container], "docker", false)
		).resolves.toStrictEqual([
			{
				container,
				localTag: TEST_LOCAL_TAG,
			},
		]);
		expect(getContainerImageTag(container, "Galaxy-Class")).toBe(
			"test-app:Galaxy"
		);
	});

	it("uses host networking for deployment builds when requested by Workers CI", async ({
		expect,
	}) => {
		const { dir, args } = createBuildArgs();
		tempDirs.push(dir);
		vi.stubEnv("WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST", "1");
		const container = {
			...dockerfileContainer,
			dockerfile: args.pathToDockerfile,
			image_build_context: dir,
		};

		await expect(
			buildContainerImages([container], "docker", false)
		).resolves.toHaveLength(1);

		expectSpawnWith([
			"build",
			"--load",
			"-t",
			TEST_LOCAL_TAG,
			"--platform",
			"linux/amd64",
			"--provenance=false",
			"--network",
			"host",
			"-f",
			"-",
			dir,
		]);
	});

	it("retags and pushes a built image using the Worker version ID tag", async ({
		expect,
	}) => {
		const builtImage: BuiltContainerImage = {
			container: dockerfileContainer,
			localTag: TEST_LOCAL_TAG,
		};

		await expect(
			pushBuiltContainerImage(
				builtImage,
				"Galaxy-Class",
				"docker",
				"some-account-id",
				undefined
			)
		).resolves.toStrictEqual({
			remoteDigest:
				"registry.cloudflare.com/some-account-id/test-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		});
		expect(vi.mocked(fetchResultMock)).toHaveBeenCalledWith(
			{},
			"/accounts/some-account-id/containers/me"
		);

		expectSpawnWith([
			"image",
			"inspect",
			TEST_LOCAL_TAG,
			"--format",
			"{{ json .RepoDigests }}",
		]);
		expectSpawnWith([
			"image",
			"inspect",
			TEST_LOCAL_TAG,
			"--format",
			"{{ .Size }} {{ len .RootFS.Layers }}",
		]);
		expectSpawnWith([
			"tag",
			TEST_LOCAL_TAG,
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:Galaxy`,
		]);
		expectNoSpawnWith(["image", "rm", TEST_LOCAL_TAG]);
		expectSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:Galaxy`,
		]);
		const tagCallIndex = vi
			.mocked(spawn)
			.mock.calls.findIndex(
				([, args]) =>
					JSON.stringify(args) ===
					JSON.stringify([
						"tag",
						TEST_LOCAL_TAG,
						`${getCloudflareContainerRegistry()}/some-account-id/test-app:Galaxy`,
					])
			);
		const pushCallIndex = vi
			.mocked(spawn)
			.mock.calls.findIndex(
				([, args]) =>
					JSON.stringify(args) ===
					JSON.stringify([
						"push",
						`${getCloudflareContainerRegistry()}/some-account-id/test-app:Galaxy`,
					])
			);
		expect(tagCallIndex).toBeLessThan(pushCallIndex);
		expect(builtImage.localTagCleaned).toBeUndefined();

		await cleanupBuiltImages([builtImage], "docker");
		expectSpawnWith(["image", "rm", TEST_LOCAL_TAG]);
		expect(builtImage.localTagCleaned).toBe(true);
	});

	it.for([
		{ jurisdiction: "eu", registry: "eu.registry.cloudflare.com" },
		{ jurisdiction: "fedramp", registry: "frm.registry.cloudflare.com" },
		{ jurisdiction: "us", registry: "us.registry.cloudflare.com" },
	])(
		"pushes a built image to the $registry registry for the $jurisdiction jurisdiction",
		async ({ jurisdiction, registry }, { expect }) => {
			const digest = `${registry}/some-account-id/test-app@sha256:${"a".repeat(64)}`;
			inspectOutputs = ["[]", "53387881 2", JSON.stringify([digest])];
			const builtImage: BuiltContainerImage = {
				container: { ...dockerfileContainer, constraints: { jurisdiction } },
				localTag: TEST_LOCAL_TAG,
			};

			await expect(
				pushBuiltContainerImage(
					builtImage,
					"Galaxy-Class",
					"docker",
					"some-account-id",
					{ compliance_region: "public" }
				)
			).resolves.toStrictEqual({ remoteDigest: digest });
			expect(
				ImageRegistriesService.generateImageRegistryCredentials
			).toHaveBeenCalledWith(registry, expect.anything());
			expectSpawnWith([
				"tag",
				TEST_LOCAL_TAG,
				`${registry}/some-account-id/test-app:Galaxy`,
			]);
			expectSpawnWith(["push", `${registry}/some-account-id/test-app:Galaxy`]);
		}
	);

	it("keeps the FedRAMP High registry for a jurisdiction", async ({
		expect,
	}) => {
		const digest = `registry.fed.cloudflare.com/some-account-id/test-app@sha256:${"a".repeat(64)}`;
		inspectOutputs = ["[]", "53387881 2", JSON.stringify([digest])];
		const builtImage: BuiltContainerImage = {
			container: {
				...dockerfileContainer,
				constraints: { jurisdiction: "us" },
			},
			localTag: TEST_LOCAL_TAG,
		};

		await expect(
			pushBuiltContainerImage(
				builtImage,
				"Galaxy-Class",
				"docker",
				"some-account-id",
				{ compliance_region: "fedramp_high" }
			)
		).resolves.toStrictEqual({ remoteDigest: digest });
		expectSpawnWith([
			"push",
			"registry.fed.cloudflare.com/some-account-id/test-app:Galaxy",
		]);
	});

	it("retains a built image when its remote digest already exists", async ({
		expect,
	}) => {
		const builtImage: BuiltContainerImage = {
			container: dockerfileContainer,
			localTag: TEST_LOCAL_TAG,
		};
		const digest = `${getCloudflareContainerRegistry()}/some-account-id/test-app@sha256:${"a".repeat(64)}`;
		inspectOutputs = [JSON.stringify([digest]), "53387881 2"];
		vi.mocked(execFileSync).mockReturnValue(
			JSON.stringify({ Descriptor: { digest: `sha256:${"a".repeat(64)}` } })
		);

		await expect(
			pushBuiltContainerImage(
				builtImage,
				"Galaxy-Class",
				"docker",
				"some-account-id"
			)
		).resolves.toEqual({ remoteDigest: digest });

		expectNoSpawnWith(["image", "rm", TEST_LOCAL_TAG]);
		expectNoSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:Galaxy`,
		]);
		expect(builtImage.localTagCleaned).toBeUndefined();
	});

	it("cleans up built deployment images that were not pushed", async ({
		expect,
	}) => {
		const builtImage: BuiltContainerImage = {
			container: dockerfileContainer,
			localTag: TEST_LOCAL_TAG,
		};

		await cleanupBuiltImages([builtImage], "docker");

		expectSpawnWith(["image", "rm", TEST_LOCAL_TAG]);
		expect(builtImage.localTagCleaned).toBe(true);
	});

	it("does not clean up built deployment images that were already cleaned", async () => {
		await cleanupBuiltImages(
			[
				{
					container: dockerfileContainer,
					localTag: TEST_LOCAL_TAG,
					localTagCleaned: true,
				},
			],
			"docker"
		);

		expectNoSpawnWith(["image", "rm", TEST_LOCAL_TAG]);
	});

	it("cleans a shared local tag once and marks all aliases cleaned", async ({
		expect,
	}) => {
		const localTag = "test-app:wrangler-shared";
		const builtImages: BuiltImage[] = [
			{ localTag },
			{ localTag },
			{ localTag },
		];

		await cleanupBuiltImages(builtImages, "docker");

		expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([
			["image", "rm", localTag],
		]);
		expect(builtImages.map((builtImage) => builtImage.localTagCleaned)).toEqual(
			[true, true, true]
		);
	});

	it("treats a later cleaned alias as authoritative for all aliases", async ({
		expect,
	}) => {
		const localTag = "test-app:wrangler-shared";
		const builtImages: BuiltImage[] = [
			{ localTag },
			{ localTag, localTagCleaned: true },
			{ localTag },
		];

		await cleanupBuiltImages(builtImages, "docker");

		expect(spawn).not.toHaveBeenCalled();
		expect(builtImages.map((builtImage) => builtImage.localTagCleaned)).toEqual(
			[true, true, true]
		);
	});

	it("does not retry failed cleanup for aliases and continues cleaning other tags", async ({
		expect,
	}) => {
		const localTag = "test-app:wrangler-shared";
		const otherLocalTag = "test-app:wrangler-other";
		const builtImages: BuiltImage[] = [
			{ localTag },
			{ localTag: otherLocalTag },
			{ localTag },
		];
		vi.mocked(spawn).mockImplementationOnce(() => {
			throw new Error("Docker is unavailable");
		});

		await expect(
			cleanupBuiltImages(builtImages, "docker")
		).resolves.toBeUndefined();

		expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([
			["image", "rm", localTag],
			["image", "rm", otherLocalTag],
		]);
		expect(builtImages.map((builtImage) => builtImage.localTagCleaned)).toEqual(
			[undefined, true, undefined]
		);
		expect(logger.debug).toHaveBeenCalledWith(
			`Cleaning up built image ${localTag} failed with error: Docker is unavailable`
		);
	});

	it("derives production tags from version IDs, not Worker tags", ({
		expect,
	}) => {
		expect(getContainerImageTag(dockerfileContainer, "Galaxy-Class")).toBe(
			"test-app:Galaxy"
		);
		expect(
			getContainerImageTag(
				dockerfileContainer,
				"11111111-2222-4333-8444-555555555555"
			)
		).toBe("test-app:11111111");
	});
});

describe("caller-specific container guidance", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("uses consumer-owned config field names", async ({ expect }) => {
		const container = {
			...dockerfileContainer,
			observability: {
				logs_enabled: true,
				target_instance_percentage: 10,
			},
		} satisfies ContainerNormalizedConfig;
		const fetchPagedListResult = vi.fn(async () => [
			{
				id: "namespace-id",
				class: container.class_name,
				name: "namespace",
				script: "worker",
				use_sqlite: true,
			},
		]) as unknown as FetchPagedListResultFetcher;
		initContainersSharedContext({
			logger,
			fetchResult: vi.fn() as never,
			fetchPagedListResult,
		});
		vi.spyOn(ApplicationsService, "listApplications").mockResolvedValue([
			{
				id: "application-id",
				name: container.name,
				configuration: {
					image: "registry.cloudflare.com/example/image:tag",
					observability: { logs: { enabled: true } },
				},
				durable_objects: { namespace_id: "namespace-id" },
			},
		] as never);

		await expect(
			deployContainers(
				{
					containers: [container],
					durable_objects: { bindings: [] },
				} as unknown as Config,
				[{ container, imageRef: { newTag: "example/image:tag" } }],
				{
					versionId: "version-id",
					accountId: "account-id",
					scriptName: "worker",
					configFileName: "test.config.ts",
					observabilityTargetPercentageField: "targetInstancePercentage",
					observabilityTargetCountField: "targetInstanceCount",
				}
			)
		).rejects.toThrow(
			"Set containers[].observability.enabled = false in your test.config.ts and deploy once, then deploy again with targetInstancePercentage or targetInstanceCount."
		);
	});
});

describe("buildCommand arguments", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		tempDirs = [];
		inspectOutputs = [];
		mockDockerProcesses();
		initContainersSharedContext({
			logger,
			fetchResult: vi.fn(),
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		for (const dir of tempDirs) {
			removeDirSync(dir);
		}
	});

	it("uses the explicit Docker path", async ({ expect }) => {
		const { dir } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: "test-app:tag",
				pathToDocker: "/custom/docker",
				push: false,
				platform: "linux/amd64",
			})
		).resolves.toBeUndefined();

		expectSpawnCommandWith("/custom/docker", [
			"build",
			"--load",
			"-t",
			"test-app:tag",
			"--platform",
			"linux/amd64",
			"--provenance=false",
			"-f",
			"-",
			dir,
		]);
	});

	it("builds for linux/arm64", async ({ expect }) => {
		const { dir } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: "test-app:tag",
				pathToDocker: "docker",
				push: false,
				platform: "linux/arm64",
			})
		).resolves.toBeUndefined();

		expectSpawnWith([
			"build",
			"--load",
			"-t",
			"test-app:tag",
			"--platform",
			"linux/arm64",
			"--provenance=false",
			"-f",
			"-",
			dir,
		]);
	});

	it("rejects unsupported platforms", async ({ expect }) => {
		const { dir } = createBuildArgs();
		tempDirs.push(dir);

		await expect(
			buildCommand({
				PATH: dir,
				tag: "test-app:tag",
				pathToDocker: "docker",
				push: false,
				platform: "linux/386",
			})
		).rejects.toThrow(
			'Unsupported platform: Platform "linux/386" is unsupported. Please use "linux/amd64" or "linux/arm64" instead.'
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("falls back to WRANGLER_DOCKER_BIN when no Docker path is provided", async ({
		expect,
	}) => {
		const { dir } = createBuildArgs();
		tempDirs.push(dir);
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/env/docker");

		await expect(
			buildCommand({
				PATH: dir,
				tag: "test-app:tag",
				push: false,
				platform: "linux/amd64",
			})
		).resolves.toBeUndefined();

		expectSpawnCommandWith("/env/docker", [
			"build",
			"--load",
			"-t",
			"test-app:tag",
			"--platform",
			"linux/amd64",
			"--provenance=false",
			"-f",
			"-",
			dir,
		]);
	});
});

describe("pushCommand", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		inspectOutputs = ["linux/amd64"];
		mockDockerProcesses();
		vi.spyOn(
			ImageRegistriesService,
			"generateImageRegistryCredentials"
		).mockResolvedValue(registryCredentials);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("validates platform, tags, and pushes to the managed registry", async ({
		expect,
	}) => {
		await pushCommand(
			{ TAG: "test-app:tag", pathToDocker: "docker" },
			"some-account-id"
		);

		expect(
			ImageRegistriesService.generateImageRegistryCredentials
		).toHaveBeenCalledWith(getCloudflareContainerRegistry(), {
			expiration_minutes: 15,
			permissions: ["push", "pull"],
		});
		expectSpawnWith([
			"image",
			"inspect",
			"test-app:tag",
			"--format",
			"{{ .Os }}/{{ .Architecture }}",
		]);
		expectSpawnWith([
			"tag",
			"test-app:tag",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
		expectSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it("falls back to WRANGLER_DOCKER_BIN when no Docker path is provided", async () => {
		vi.stubEnv("WRANGLER_DOCKER_BIN", "/env/docker");

		await pushCommand({ TAG: "test-app:tag" }, "some-account-id");

		expectSpawnCommandWith("/env/docker", [
			"image",
			"inspect",
			"test-app:tag",
			"--format",
			"{{ .Os }}/{{ .Architecture }}",
		]);
		expectSpawnCommandWith("/env/docker", [
			"tag",
			"test-app:tag",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
		expectSpawnCommandWith("/env/docker", [
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it("pushes linux/arm64 images", async () => {
		inspectOutputs = ["linux/arm64"];

		await pushCommand(
			{ TAG: "test-app:tag", pathToDocker: "docker" },
			"some-account-id"
		);

		expectSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});

	it.for([
		"us.registry.cloudflare.com",
		"eu.registry.cloudflare.com",
		"frm.registry.cloudflare.com",
	])(
		"logs into and pushes to jurisdictional registry %s",
		async (domain, { expect }) => {
			await pushCommand(
				{ TAG: `${domain}/test-app:tag`, pathToDocker: "docker" },
				"some-account-id"
			);

			expect(
				ImageRegistriesService.generateImageRegistryCredentials
			).toHaveBeenCalledWith(domain, {
				expiration_minutes: 15,
				permissions: ["push", "pull"],
			});
			expectSpawnWith([
				"tag",
				`${domain}/test-app:tag`,
				`${domain}/some-account-id/test-app:tag`,
			]);
			expectSpawnWith(["push", `${domain}/some-account-id/test-app:tag`]);
		}
	);

	it("rejects unsupported image platforms", async ({ expect }) => {
		inspectOutputs = ["linux/386"];

		await expect(
			pushCommand(
				{ TAG: "test-app:tag", pathToDocker: "docker" },
				"some-account-id"
			)
		).rejects.toThrow(
			"Unsupported platform: Image platform (linux/386) is not linux/amd64 or linux/arm64"
		);
		expectNoSpawnWith([
			"push",
			`${getCloudflareContainerRegistry()}/some-account-id/test-app:tag`,
		]);
	});
});
