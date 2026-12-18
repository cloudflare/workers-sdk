import {
	getLogLevel,
	logRaw,
	setLogLevel,
} from "@cloudflare/cli-shared-helpers";
import {
	ApplicationsService,
	InstanceType,
	apply,
	buildAndMaybePush,
	listDurableObjects,
	pushImageIfChanged,
	SchedulingPolicy,
} from "@cloudflare/containers-shared";
import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { logger } from "../../logger";
import { deployPreviewContainers } from "../../preview/containers";
import { collectCLIOutput } from "../helpers/collect-cli-output";
import { mockConsoleMethods } from "../helpers/mock-console";
import type {
	ContainerNormalizedConfig,
	SharedContainerConfig,
} from "@cloudflare/containers-shared";
import type { DeploymentResource } from "@cloudflare/deploy-helpers";
import type { Config } from "@cloudflare/workers-utils/config";

vi.mock("../../cloudchamber/common", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../cloudchamber/common")>()),
	fillOpenAPIConfiguration: vi.fn(),
}));
vi.mock("@cloudflare/containers-shared", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/containers-shared")>()),
	apply: vi.fn(),
	buildAndMaybePush: vi.fn(),
	listDurableObjects: vi.fn(),
	pushImageIfChanged: vi.fn(),
}));

const PREVIEW_APP_NAME = "test-worker_my-feature_MyContainer";
const ACCOUNT_ID = "some-account-id";

function containerConfig(
	overrides: Partial<SharedContainerConfig> = {}
): ContainerNormalizedConfig {
	return {
		name: PREVIEW_APP_NAME,
		class_name: "MyContainer",
		max_instances: 0,
		scheduling_policy: SchedulingPolicy.DEFAULT,
		rollout_step_percentage: [90, 10],
		rollout_kind: "full_auto",
		rollout_active_grace_period: 0,
		constraints: {},
		instance_type: InstanceType.LITE,
		observability: { logs_enabled: true },
		dockerfile: "/abs/path/Dockerfile",
		image_build_context: "/abs/path",
		...overrides,
	};
}

const deployment = {
	id: "deployment-id",
	env: {
		MY_CONTAINER: {
			type: "durable_object_namespace",
			class_name: "MyContainer",
			namespace_id: "preview-do-ns-id",
		},
	},
} as unknown as DeploymentResource;

describe("deployPreviewContainers", () => {
	const std = mockConsoleMethods();
	const cliOut = collectCLIOutput();
	const defaultLogLevel = getLogLevel();

	afterEach(() => setLogLevel(defaultLogLevel));

	beforeEach(() => {
		setLogLevel("log");
		vi.mocked(apply).mockReset();
		vi.mocked(buildAndMaybePush).mockReset();
		vi.mocked(listDurableObjects).mockReset();
		vi.mocked(pushImageIfChanged).mockReset();
		vi.mocked(listDurableObjects).mockResolvedValue([]);
		vi.mocked(buildAndMaybePush).mockResolvedValue({ newTag: "built:tag" });
		vi.mocked(pushImageIfChanged).mockResolvedValue({
			remoteDigest: "registry.cloudflare.com/some-account-id/test@sha256:abc",
		});
	});

	// Docker rejects uppercase characters in an image repository name, but the
	// Cloudchamber application name must stay byte-identical to the name the
	// control plane generates, which embeds the PascalCase DO class name.
	test("should lowercase the image repository name while preserving the application name", async ({
		expect,
	}) => {
		const container = containerConfig();
		const config = {
			...defaultWranglerConfig,
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
		});

		expect(buildAndMaybePush).toHaveBeenCalledWith(
			expect.objectContaining({
				tag: "test-worker_my-feature_mycontainer:deployment",
			}),
			expect.any(String),
			true,
			expect.objectContaining({ name: "test-worker_my-feature_mycontainer" }),
			false,
			{ compliance_region: undefined, jurisdiction: undefined }
		);
		expect(vi.mocked(apply).mock.calls[0]?.[1]).toMatchObject({
			name: PREVIEW_APP_NAME,
		});
		expect(vi.mocked(apply).mock.calls[0]?.[0]).toMatchObject({
			configFileName: "Wrangler config",
		});
	});

	test("should lowercase an uppercase preview slug in the image repository name", async ({
		expect,
	}) => {
		const container = containerConfig({
			name: "test-worker_Feature-MyBranch_MyContainer",
		});
		const config = {
			...defaultWranglerConfig,
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
		});

		expect(vi.mocked(buildAndMaybePush).mock.calls[0]?.[0]).toMatchObject({
			tag: "test-worker_feature-mybranch_mycontainer:deployment",
		});
	});

	// The image push target is derived from the compliance region, so an account
	// in a restricted region must not fall back to the public registry.
	test("should forward the compliance region to the image build", async ({
		expect,
	}) => {
		const container = containerConfig();
		const config = {
			...defaultWranglerConfig,
			compliance_region: "fedramp_high",
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
		});

		expect(vi.mocked(buildAndMaybePush).mock.calls[0]?.[5]).toMatchObject({
			compliance_region: "fedramp_high",
		});
	});

	test("should forward the Container's jurisdiction to the image build", async ({
		expect,
	}) => {
		const container = containerConfig({ constraints: { jurisdiction: "eu" } });
		const config = {
			...defaultWranglerConfig,
			compliance_region: "public",
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
		});

		expect(vi.mocked(buildAndMaybePush).mock.calls[0]?.[5]).toStrictEqual({
			compliance_region: "public",
			jurisdiction: "eu",
		});
	});

	// Deployed namespaces, including the parent's, must never be selected for
	// this preview's container. The class-name-keyed map would otherwise let a
	// binding with an explicit script name overwrite the local entry.
	test.for(["owner-worker", "test-worker"])(
		"should ignore a binding to deployed Worker %s that shares a class name",
		async (scriptName, { expect }) => {
			const container = containerConfig();
			const config = {
				...defaultWranglerConfig,
				name: "test-worker",
				containers: [container],
			} as unknown as Config;
			const deploymentWithCrossScriptBinding = {
				id: "deployment-id",
				env: {
					MY_CONTAINER: {
						type: "durable_object_namespace",
						class_name: "MyContainer",
						namespace_id: "preview-do-ns-id",
					},
					// Declared last so an unfiltered map would select deployed storage
					// instead of the preview's namespace, even for its parent Worker.
					FOREIGN_CONTAINER: {
						type: "durable_object_namespace",
						class_name: "MyContainer",
						namespace_id: "other-worker-do-ns-id",
						script_name: scriptName,
					},
				},
			} as unknown as DeploymentResource;

			await deployPreviewContainers(
				config,
				[container],
				deploymentWithCrossScriptBinding,
				ACCOUNT_ID,
				{ quiet: false }
			);

			expect(vi.mocked(apply).mock.calls[0]?.[0]).toMatchObject({
				durable_object_namespace_id: "preview-do-ns-id",
			});
		}
	);

	test("should not build an image for a container configured with an image URI", async ({
		expect,
	}) => {
		const container = {
			...containerConfig(),
			dockerfile: undefined,
			image_build_context: undefined,
			image_uri: "registry.cloudflare.com/some-account-id/test:latest",
		} as unknown as ContainerNormalizedConfig;
		delete (container as Record<string, unknown>).dockerfile;
		const config = {
			...defaultWranglerConfig,
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
		});

		expect(buildAndMaybePush).not.toHaveBeenCalled();
		expect(vi.mocked(apply).mock.calls[0]?.[0]).toMatchObject({
			imageRef: {
				newTag: "registry.cloudflare.com/some-account-id/test:latest",
			},
		});
	});

	test("should push a locally built Build Output image before applying it", async ({
		expect,
	}) => {
		const container = {
			...containerConfig({ constraints: { jurisdiction: "us" } }),
			dockerfile: undefined,
			image_build_context: undefined,
			image_uri: "registry.cloudflare.com/some-account-id/test:latest",
		} as unknown as ContainerNormalizedConfig;
		delete (container as Record<string, unknown>).dockerfile;
		const config = {
			...defaultWranglerConfig,
			containers: [container],
		} as unknown as Config;

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: false,
			localImageReferences: new Map([
				["MyContainer", "cloudflare-build/project/test:build-id"],
			]),
		});

		expect(pushImageIfChanged).toHaveBeenCalledWith({
			pathToDocker: expect.any(String),
			sourceTag: "cloudflare-build/project/test:build-id",
			targetTag: "cloudflare-build/project/test:build-id",
			accountId: ACCOUNT_ID,
			complianceConfig: { compliance_region: undefined, jurisdiction: "us" },
			containerConfig: container,
			cleanupSourceTag: false,
		});
		expect(buildAndMaybePush).not.toHaveBeenCalled();
		expect(vi.mocked(apply).mock.calls[0]?.[0]).toMatchObject({
			imageRef: {
				remoteDigest: "registry.cloudflare.com/some-account-id/test@sha256:abc",
			},
		});
	});

	// `logger` drops a message above its level instead of redirecting it, so a
	// level of `error` discards warnings rather than leaving them on stderr.
	test("should keep warnings on stderr while suppressing stdout", async ({
		expect,
	}) => {
		const container = containerConfig();
		const config = {
			...defaultWranglerConfig,
			containers: [container],
		} as unknown as Config;
		vi.mocked(apply).mockImplementation(async () => {
			logger.warn("a container warning");
		});

		await deployPreviewContainers(config, [container], deployment, ACCOUNT_ID, {
			quiet: true,
		});

		expect(std.warn).toContain("a container warning");
		expect(std.out).toBe("");
	});

	test.for([false, true])(
		"isolates overlapping container output (second quiet=%s)",
		async (secondQuiet, { expect, onTestFinished }) => {
			const container = containerConfig();
			const config = {
				...defaultWranglerConfig,
				containers: [container],
			} as unknown as Config;
			const firstStarted = Promise.withResolvers<void>();
			const secondStarted = Promise.withResolvers<void>();
			const releaseFirst = Promise.withResolvers<void>();
			const releaseSecond = Promise.withResolvers<void>();
			const { apply: applyApplication } = await vi.importActual<
				typeof import("@cloudflare/containers-shared")
			>("@cloudflare/containers-shared");
			const list = vi
				.spyOn(ApplicationsService, "listApplications")
				.mockResolvedValue([]);
			const create = vi
				.spyOn(ApplicationsService, "createApplication")
				.mockResolvedValue({
					id: "app-id",
					name: PREVIEW_APP_NAME,
					account_id: ACCOUNT_ID,
					created_at: "2026-01-01T00:00:00Z",
					version: 1,
					scheduling_policy: SchedulingPolicy.DEFAULT,
					instances: 0,
					configuration: { image: "built:tag" },
				});
			onTestFinished(() => {
				list.mockRestore();
				create.mockRestore();
			});
			vi.mocked(apply)
				.mockImplementationOnce(async (...args) => {
					firstStarted.resolve();
					await releaseFirst.promise;
					logger.log("first container progress");
					logger.warn("first container warning");
					await applyApplication(...args);
				})
				.mockImplementationOnce(async (...args) => {
					secondStarted.resolve();
					await releaseSecond.promise;
					logger.log("second container progress");
					logger.warn("second container warning");
					await applyApplication(...args);
				});

			const first = deployPreviewContainers(
				config,
				[container],
				deployment,
				ACCOUNT_ID,
				{ quiet: true }
			);
			await firstStarted.promise;
			const second = deployPreviewContainers(
				config,
				[container],
				deployment,
				ACCOUNT_ID,
				{ quiet: secondQuiet }
			);
			await secondStarted.promise;
			logRaw("outside progress during deployments");
			releaseFirst.resolve();
			await first;
			const outputAfterFirst = cliOut.out;
			logRaw("outside progress after first deployment");
			releaseSecond.resolve();
			await second;

			expect(outputAfterFirst).toBe("outside progress during deployments\n");
			expect(cliOut.out).toContain("outside progress after first deployment");
			expect(create).toHaveBeenCalledTimes(2);
			expect(std.out).not.toContain("first container progress");
			if (secondQuiet) {
				expect(cliOut.out).toBe(
					"outside progress during deployments\noutside progress after first deployment\n"
				);
				expect(std.out).not.toContain("second container progress");
			} else {
				expect(cliOut.out).toContain("Created application");
				expect(std.out).toContain("second container progress");
			}
			expect(std.warn).toContain("first container warning");
			expect(std.warn).toContain("second container warning");
			expect(getLogLevel()).toBe("log");
		}
	);
});
