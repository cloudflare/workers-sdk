import path from "node:path";
import {
	createContainerDevPlan,
	createContainerDevPlanForCfConfig,
	generateContainerBuildId,
	isCloudflareRegistryImage,
	prepareContainerImagesForDev,
	resolveDockerHost,
} from "@cloudflare/containers-shared";
import { resolveCfComplianceRegion } from "@cloudflare/workers-utils/compliance";
import { getDockerPath } from "@cloudflare/workers-utils/docker-path";
import { UserError } from "@cloudflare/workers-utils/errors";
import type { LoadedNewConfig } from "./new-config";
import type {
	ContainerDevOptions,
	ContainerDevPlan,
	ContainerDevRuntimeOptions,
	ViteLogger,
} from "@cloudflare/containers-shared";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";
import type { V4MiniflareOptions } from "miniflare";
import type { TestProject, Vitest } from "vitest/node";

interface ProjectContainerEnvironment {
	containerBuildId: string;
	containerEngine: NonNullable<V4MiniflareOptions["containerEngine"]>;
	/** Runtime options of each Container-backed Durable Object class. */
	containerRuntimeOptions: Map<string, ContainerDevRuntimeOptions>;
}

/**
 * The local Containers of a Vitest project's Worker, independent of the format
 * of the configuration file that defines them.
 */
export interface ProjectContainerConfiguration {
	/**
	 * Gets the compliance configuration that selects the registry domain of
	 * Cloudflare-managed images. It's only called once a Durable Object uses a
	 * Container.
	 */
	getComplianceConfig: () => ComplianceConfig;
	/** Docker engine the configuration selects, if any. */
	containerEngine?: NonNullable<V4MiniflareOptions["containerEngine"]>;
	/** Command that configures registry credentials, for error messages. */
	registryConfigureCommand: string;
	/**
	 * How to run the project's tests without Docker, for the error shown when
	 * Docker cannot be reached. Absent when the configuration cannot disable
	 * local Containers.
	 */
	dockerUnavailableHint?: string;
	/**
	 * Configuration the plan derives from, including the path of the file that
	 * defines it; images are prepared again when it changes.
	 */
	planInputs: unknown;
	/**
	 * Plans the images to prepare and the runtime options of each
	 * Container-backed Durable Object class.
	 *
	 * @param containerBuildId - Build ID that tags the prepared images.
	 * @returns The plan, or `undefined` when no Durable Object uses a Container.
	 */
	createPlan(containerBuildId: string): ContainerDevPlan | undefined;
}

interface PreparationState {
	abort?: () => void;
	cancelled: boolean;
}

interface EnvironmentEntry {
	fingerprint: string;
	logger: ViteLogger;
	state: PreparationState;
	preparation: Promise<ProjectContainerEnvironment>;
}

interface ContainerInputs {
	dockerfiles: Set<string>;
	buildContexts: Set<string>;
}

type WatchTriggerPattern = NonNullable<
	Vitest["config"]["watchTriggerPatterns"]
>[number];

/** Container state owned by one Vitest instance. */
interface VitestContainers {
	closing: boolean;
	environments: Map<TestProject, EnvironmentEntry>;
	/** Local Docker inputs of each project with Dockerfile-built images. */
	inputs: Map<TestProject, ContainerInputs>;
	/** Vite watcher that `onInputChange` is subscribed to. */
	watcher?: Vitest["vite"]["watcher"];
	onInputChange: (filePath: string) => void;
	rerunTrigger: WatchTriggerPattern;
}

const containersByVitest = new WeakMap<Vitest, VitestContainers>();
// Instances whose image preparation must be cancelled if the process exits.
const activeContainers = new Set<VitestContainers>();
const CONTAINER_INPUT_EVENTS = [
	"change",
	"add",
	"unlink",
	"addDir",
	"unlinkDir",
] as const;

function getEnvironmentFingerprint(
	containerConfig: ProjectContainerConfiguration,
	dockerPath: string,
	containerEngine: NonNullable<V4MiniflareOptions["containerEngine"]>
): string {
	return JSON.stringify([
		dockerPath,
		containerEngine,
		containerConfig.planInputs,
	]);
}

function abortPreparation(
	abort: (() => void) | undefined,
	logger: ViteLogger
): void {
	try {
		abort?.();
	} catch (error) {
		logger.warn(
			`Container image preparation cancellation failed: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

function cancelEntry(entry: EnvironmentEntry): void {
	entry.state.cancelled = true;
	const abort = entry.state.abort;
	entry.state.abort = undefined;
	abortPreparation(abort, entry.logger);
}

function cancelEnvironments(containers: VitestContainers): void {
	for (const entry of containers.environments.values()) {
		cancelEntry(entry);
	}
	containers.environments.clear();
}

function isContainerInput(inputs: ContainerInputs, filePath: string): boolean {
	if (inputs.dockerfiles.has(filePath)) {
		return true;
	}
	for (const buildContext of inputs.buildContexts) {
		const relativePath = path.relative(buildContext, filePath);
		const isOutsideBuildContext =
			relativePath === ".." ||
			relativePath.startsWith(`..${path.sep}`) ||
			path.isAbsolute(relativePath);
		if (!isOutsideBuildContext) {
			return true;
		}
	}
	return false;
}

function getProjectsUsingInput(
	containers: VitestContainers,
	changedPath: string
): TestProject[] {
	const filePath = path.resolve(changedPath);
	return [...containers.inputs]
		.filter(([, inputs]) => isContainerInput(inputs, filePath))
		.map(([project]) => project);
}

function stopWatching(containers: VitestContainers): void {
	for (const event of CONTAINER_INPUT_EVENTS) {
		containers.watcher?.off(event, containers.onInputChange);
	}
	containers.watcher = undefined;
}

function unwatchProject(project: TestProject): void {
	const containers = containersByVitest.get(project.vitest);
	if (containers?.inputs.delete(project) && containers.inputs.size === 0) {
		stopWatching(containers);
	}
}

function watchProjectInputs(
	containers: VitestContainers,
	project: TestProject,
	containerOptions: ContainerDevOptions[]
): void {
	const dockerfiles = new Set<string>();
	const buildContexts = new Set<string>();
	for (const option of containerOptions) {
		if ("dockerfile" in option) {
			dockerfiles.add(path.resolve(option.dockerfile));
			buildContexts.add(path.resolve(option.image_build_context));
		}
	}
	if (dockerfiles.size === 0) {
		unwatchProject(project);
		return;
	}

	const vitest = project.vitest;
	const watcher = vitest.vite.watcher;
	if (containers.watcher !== watcher) {
		stopWatching(containers);
		for (const event of CONTAINER_INPUT_EVENTS) {
			watcher.on(event, containers.onInputChange);
		}
		containers.watcher = watcher;
	}
	// Vitest resolves a new config on restart, which drops the trigger.
	vitest.config.watchTriggerPatterns ??= [];
	if (!vitest.config.watchTriggerPatterns.includes(containers.rerunTrigger)) {
		vitest.config.watchTriggerPatterns.push(containers.rerunTrigger);
	}
	containers.inputs.set(project, { dockerfiles, buildContexts });
	watcher.add([...dockerfiles, ...buildContexts]);
}

function closeContainers(containers: VitestContainers): void {
	containers.closing = true;
	stopWatching(containers);
	containers.inputs.clear();
	cancelEnvironments(containers);
	activeContainers.delete(containers);
	if (activeContainers.size === 0) {
		process.off("exit", cancelContainerPreparationOnProcessExit);
	}
}

function getContainers(vitest: Vitest): VitestContainers {
	let containers = containersByVitest.get(vitest);
	if (containers === undefined) {
		const created: VitestContainers = {
			closing: false,
			environments: new Map(),
			inputs: new Map(),
			// Every input event invalidates cached images. Vitest reruns only for
			// changed and added files (see rerunTrigger), so a deleted input takes
			// effect on the next run, as with deleted modules.
			onInputChange(filePath) {
				for (const project of getProjectsUsingInput(created, filePath)) {
					dropEnvironment(project);
				}
			},
			rerunTrigger: {
				// Inputs change as projects are prepared, so match every path here
				// and select Container inputs in testsToRun().
				pattern: /^/,
				testsToRun(filePath) {
					// Like forceRerunTriggers, rerun every test: Container images
					// are shared runtime state rather than imported modules.
					return getProjectsUsingInput(created, filePath).length > 0
						? vitest.state.getFilepaths()
						: undefined;
				},
			},
		};
		// Vitest keeps close handlers across configuration restarts, so register
		// once per instance.
		vitest.onClose(() => closeContainers(created));
		containersByVitest.set(vitest, created);
		containers = created;
	}
	return containers;
}

function dropEnvironment(project: TestProject): void {
	const environments = containersByVitest.get(project.vitest)?.environments;
	const entry = environments?.get(project);
	if (environments !== undefined && entry !== undefined) {
		environments.delete(project);
		cancelEntry(entry);
	}
}

function setEnvironment(
	containers: VitestContainers,
	project: TestProject,
	entry: EnvironmentEntry
): void {
	dropEnvironment(project);
	containers.environments.set(project, entry);
	if (activeContainers.size === 0) {
		process.on("exit", cancelContainerPreparationOnProcessExit);
	}
	activeContainers.add(containers);
}

/**
 * Starts Container lifecycle for a newly configured Vitest server.
 * Vitest reuses the same instance after configuration restarts, so this
 * clears shutdown state from the previous configuration generation.
 */
export function beginContainerConfiguration(vitest: Vitest): void {
	getContainers(vitest).closing = false;
}

function getPreparationError(project: TestProject, error: unknown): UserError {
	const detail = error instanceof Error ? error.message : String(error);
	return new UserError(
		`Unable to prepare Containers for Vitest project ${JSON.stringify(project.name)}.\n\n${detail}`,
		{ cause: error, telemetryMessage: false }
	);
}

async function prepareImages(
	containerConfig: ProjectContainerConfiguration,
	dockerPath: string,
	containerOptions: ContainerDevOptions[],
	state: PreparationState,
	logger: ViteLogger
): Promise<void> {
	const complianceConfig = containerConfig.getComplianceConfig();
	if (
		containerOptions.some(
			(option) =>
				"image_uri" in option &&
				isCloudflareRegistryImage(option.image_uri, complianceConfig)
		)
	) {
		throw new UserError(
			"Cloudflare-managed registry images are not yet supported by the Vitest plugin. " +
				"Use a Dockerfile, including one whose FROM instruction references the image, or an external registry image.",
			{ telemetryMessage: false }
		);
	}

	const result = await prepareContainerImagesForDev({
		dockerPath,
		containerOptions,
		onContainerImagePreparationStart: ({ abort }) => {
			if (state.cancelled) {
				abortPreparation(abort, logger);
				return;
			}
			state.abort = abort;
		},
		onContainerImagePreparationEnd: () => {
			state.abort = undefined;
		},
		logger,
		complianceConfig,
		dockerUnavailableHint: containerConfig.dockerUnavailableHint,
		registryConfigureCommand: containerConfig.registryConfigureCommand,
		operation: "running tests",
	});

	if (state.cancelled || result.aborted) {
		throw new Error("Container image preparation was aborted");
	}
}

/**
 * Gets the local Containers that a Wrangler configuration defines.
 *
 * @param config - Normalized Worker configuration.
 * @param configPath - Absolute path to the Wrangler configuration file.
 * @returns The Containers, or `undefined` when `dev.enable_containers` is
 * `false`.
 */
export function getWranglerContainerConfiguration(
	config: Config,
	configPath: string
): ProjectContainerConfiguration | undefined {
	if (!config.dev.enable_containers) {
		return undefined;
	}
	return {
		getComplianceConfig: () => config,
		containerEngine: config.dev.container_engine,
		registryConfigureCommand: "wrangler containers registries configure",
		dockerUnavailableHint: `To run these tests without Docker, set dev.enable_containers to false in your ${path.basename(configPath)}. This also disables Containers in \`wrangler dev\`.`,
		planInputs: [
			configPath,
			config.compliance_region,
			config.containers,
			config.exports,
		],
		createPlan: (containerBuildId) =>
			createContainerDevPlan({
				containers: config.containers,
				exports: config.exports,
				containerBuildId,
				configPath,
				complianceConfig: config,
			}),
	};
}

/**
 * Gets the local Containers that a `cloudflare.config.ts` defines.
 *
 * @param config - The loaded `cloudflare.config.ts`.
 * @param configPath - Absolute path to the `cloudflare.config.ts` file.
 * @returns The Containers.
 */
export function getCloudflareConfigContainerConfiguration(
	{ containers, settings, worker }: LoadedNewConfig,
	configPath: string
): ProjectContainerConfiguration {
	return {
		// `CLOUDFLARE_COMPLIANCE_REGION` takes precedence over the configured
		// region, as in cf
		getComplianceConfig: () => ({
			compliance_region: resolveCfComplianceRegion(settings.complianceRegion),
		}),
		registryConfigureCommand: "cf containers registries create",
		dockerUnavailableHint:
			"To run these tests without Docker, pass `containers: false` to `cloudflareTest()`. This leaves `ctx.container` `undefined` in Durable Objects, so code that uses it will fail.",
		planInputs: [
			configPath,
			settings.complianceRegion,
			containers,
			worker.exports,
		],
		createPlan: (containerBuildId) =>
			createContainerDevPlanForCfConfig({
				containers,
				exports: worker.exports,
				// Like `entrypoint`, image paths are relative to the config's directory
				root: path.dirname(configPath),
				containerBuildId,
				complianceRegion: settings.complianceRegion,
			}),
	};
}

/**
 * Prepares the local Container environment shared by one Vitest project.
 * Successful preparation remains cached until Vitest closes, the project's
 * Container configuration changes, or, in watch mode, a Dockerfile or
 * build-context file changes.
 *
 * @param project - Vitest project that owns the prepared environment.
 * @param containerConfig - Containers of the project's Worker, if it has any.
 * @param logger - Logger used by image preparation and cancellation.
 * @returns Runtime Container options, or `undefined` when no Durable Object
 * uses a Container.
 */
export async function prepareProjectContainers(
	project: TestProject,
	containerConfig: ProjectContainerConfiguration | undefined,
	logger: ViteLogger
): Promise<ProjectContainerEnvironment | undefined> {
	if (containerConfig === undefined) {
		unwatchProject(project);
		dropEnvironment(project);
		return undefined;
	}

	const containerBuildId = generateContainerBuildId();
	let plan: ContainerDevPlan | undefined;
	try {
		plan = containerConfig.createPlan(containerBuildId);
	} catch (error) {
		throw getPreparationError(project, error);
	}
	if (plan === undefined) {
		unwatchProject(project);
		dropEnvironment(project);
		return undefined;
	}

	const containers = getContainers(project.vitest);
	if (containers.closing) {
		throw getPreparationError(
			project,
			new Error("Container image preparation was aborted")
		);
	}

	const dockerPath = getDockerPath();
	const containerEngine =
		containerConfig.containerEngine ?? resolveDockerHost(dockerPath);
	const fingerprint = getEnvironmentFingerprint(
		containerConfig,
		dockerPath,
		containerEngine
	);
	const existing = containers.environments.get(project);
	if (existing?.fingerprint === fingerprint) {
		return existing.preparation;
	}

	const state: PreparationState = {
		cancelled: false,
	};
	const environment: ProjectContainerEnvironment = {
		containerBuildId,
		containerEngine,
		containerRuntimeOptions: plan.containerRuntimeOptions,
	};
	const preparation = prepareImages(
		containerConfig,
		dockerPath,
		plan.containerOptions,
		state,
		logger
	)
		.then(() => environment)
		.catch((error: unknown) => {
			throw getPreparationError(project, error);
		});
	const entry: EnvironmentEntry = {
		fingerprint,
		logger,
		state,
		preparation,
	};
	setEnvironment(containers, project, entry);
	watchProjectInputs(containers, project, plan.containerOptions);

	try {
		return await preparation;
	} catch (error) {
		if (containers.environments.get(project) === entry) {
			dropEnvironment(project);
		}
		throw error;
	}
}

/** Cancels in-progress Container image preparation during process exit. */
export function cancelContainerPreparationOnProcessExit(): void {
	for (const containers of activeContainers) {
		cancelEnvironments(containers);
	}
}
