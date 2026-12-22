import assert from "node:assert";
import { createHash } from "node:crypto";
import path from "node:path";
import {
	getCloudflareContainerRegistry,
	resolveCfComplianceRegion,
	splitContainerImageRegistry,
} from "@cloudflare/workers-utils/compliance";
import {
	getResolvedDurableObjectContainerApps,
	isDockerfile,
	isDurableObjectContainerApp,
	resolveContainerClassName,
} from "@cloudflare/workers-utils/config";
import { resolveInputContainerImage } from "./input-container-image";
import { getDevContainerImageName } from "./knobs";
import { MF_DEV_CONTAINER_PREFIX } from "./registry";
import type {
	ContainerDevOptions,
	ContainerDevPlan,
	ContainerDevRuntimeOptions,
} from "./types";
import type {
	ParsedContainerConfig,
	ParsedWorkerConfig,
	ParsedBuildOutputContainerConfig,
	ParsedBuildOutputWorkerConfig,
	ParsedSettings,
} from "@cloudflare/config";
import type { ComplianceConfig } from "@cloudflare/workers-utils/compliance";
import type { Config } from "@cloudflare/workers-utils/config";

type CreateContainerDevPlanOptions = {
	containers: Config["containers"];
	exports: Config["exports"];
	configPath?: string;
	containerBuildId?: string;
	/** Selects the registry that Durable Object images without a host are pulled from. */
	complianceConfig?: ComplianceConfig;
};

type NamedContainerDevOptions = ContainerDevOptions & { image_name: string };

type ContainerPlanExports =
	| ParsedWorkerConfig["exports"]
	| ParsedBuildOutputWorkerConfig["exports"];

/**
 * A Worker export of parsed `cloudflare.config.ts` or Build Output
 * configuration as Miniflare takes it: a Durable Object class's Container is
 * the runtime options of its prepared images instead of the Container's name.
 */
type MiniflareWorkerExport =
	NonNullable<ContainerPlanExports>[string] extends infer WorkerExport
		? WorkerExport extends { type: "durable-object"; storage: unknown }
			? Omit<WorkerExport, "container"> & {
					container: ContainerDevRuntimeOptions | undefined;
				}
			: WorkerExport
		: never;

type ContainerPlanDefinition<TImage> =
	| {
			name: string;
			schedulingPolicy: "durable-object";
			images?: Record<string, TImage & { jurisdictions?: readonly string[] }>;
	  }
	| {
			name: string;
			schedulingPolicy?: "default" | "regional";
			image: TImage;
	  };

type ContainerImagePlan = {
	reference: string;
	containerOption?: ContainerDevOptions;
};

const MAX_DOCKER_REPOSITORY_NAME_LENGTH = 255;
const MAX_NAMED_IMAGE_SLUG_LENGTH =
	MAX_DOCKER_REPOSITORY_NAME_LENGTH - MF_DEV_CONTAINER_PREFIX.length - 1;
const IMAGE_ID_HASH_LENGTH = 12;

/** Returns the deterministic Docker tag used for one local named image. */
function getNamedContainerImageTag(
	className: string,
	imageName: string,
	containerBuildId: string
): string {
	const identity = `${className}\0${imageName}`;
	const classSlug = getDockerRepositorySlug(className);
	const imageSlug = getDockerRepositorySlug(imageName);
	const identityHash = createHash("sha256")
		.update(identity)
		.digest("hex")
		.slice(0, IMAGE_ID_HASH_LENGTH);
	const readableSlug = `${classSlug || "container"}-${imageSlug || "image"}`;
	const prefix = readableSlug
		.slice(0, MAX_NAMED_IMAGE_SLUG_LENGTH - identityHash.length - 1)
		.replace(/-+$/g, "");
	return getDevContainerImageName(
		`${prefix}-${identityHash}`,
		containerBuildId
	);
}

function getDockerRepositorySlug(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/**
 * Returns a Durable Object-managed Container image reference that Docker can
 * pull. An image with `jurisdictions` is pulled from the first one's registry,
 * whatever host its reference names, since deploys also use the registries of
 * its jurisdictions. Without `jurisdictions`, a reference with a registry host
 * is pulled as written, and one without from the default registry.
 *
 * @param image - Image reference, with or without a registry host.
 * @param jurisdictions - The image's `jurisdictions`.
 * @param getComplianceConfig - Returns the compliance configuration used to
 * select the registry. Only called when this function selects the registry.
 * @returns The reference with a registry host.
 */
function getPullableDurableObjectImageReference(
	image: string,
	jurisdictions: readonly string[] | undefined,
	getComplianceConfig: () => ComplianceConfig | undefined
): string {
	const { registry, path: imagePath } = splitContainerImageRegistry(image);
	if (registry !== undefined && jurisdictions === undefined) {
		return image;
	}
	const imageRegistry = getCloudflareContainerRegistry({
		compliance_region: getComplianceConfig()?.compliance_region,
		jurisdiction: jurisdictions?.[0],
	});
	return `${imageRegistry}/${imagePath}`;
}

/**
 * `CLOUDFLARE_COMPLIANCE_REGION` takes precedence over the configured region,
 * as in `cf`.
 */
function getCfComplianceConfig(
	complianceRegion: ParsedSettings["complianceRegion"]
): ComplianceConfig {
	return { compliance_region: resolveCfComplianceRegion(complianceRegion) };
}

function requireContainerBuildId(containerBuildId: string | undefined): string {
	if (containerBuildId === undefined) {
		throw new Error(
			"Build ID should be set when a Container image requires preparation"
		);
	}
	return containerBuildId;
}

/**
 * Builds the local image and runtime plan for a Worker's Container
 * configuration, shared by Wrangler and the Vite plugin.
 *
 * @param options - Worker container configuration and optional generated build ID.
 * @returns Local container plan, or `undefined` when no Container runtime or
 * image preparation is needed.
 * @throws If image preparation is required without a build ID.
 */
export function createContainerDevPlan(
	options: CreateContainerDevPlanOptions
): ContainerDevPlan | undefined {
	const {
		containers,
		exports,
		containerBuildId,
		configPath,
		complianceConfig,
	} = options;

	if (!containers?.length) {
		return undefined;
	}

	const containerOptions: ContainerDevOptions[] = [];
	const containerRuntimeOptions = new Map<string, ContainerDevRuntimeOptions>();
	const durableObjectContainerAppsByName = new Map(
		getResolvedDurableObjectContainerApps(containers, exports).map(
			(container) => [container.name, container] as const
		)
	);

	for (const container of containers) {
		if (isDurableObjectContainerApp(container)) {
			const resolvedContainer = durableObjectContainerAppsByName.get(
				container.name
			);
			if (resolvedContainer === undefined) {
				throw new Error(
					`Expected Durable Object-managed Container "${container.name}" to be resolved`
				);
			}
			const className = resolvedContainer.class_name;
			const namedOptions: NamedContainerDevOptions[] = [];
			const baseDir = configPath ? path.dirname(configPath) : process.cwd();
			for (const [imageName, image] of Object.entries(container.images ?? {})) {
				const imageTag = getNamedContainerImageTag(
					className,
					imageName,
					requireContainerBuildId(containerBuildId)
				);
				if (image.dockerfile !== undefined) {
					const dockerfile = path.resolve(baseDir, image.dockerfile);
					namedOptions.push({
						dockerfile,
						image_build_context:
							image.build_context === undefined
								? path.dirname(dockerfile)
								: path.resolve(baseDir, image.build_context),
						image_vars: image.build_vars,
						class_name: className,
						image_name: imageName,
						image_tag: imageTag,
					});
				} else {
					namedOptions.push({
						image_uri: getPullableDurableObjectImageReference(
							image.image,
							image.jurisdictions,
							() => complianceConfig
						),
						class_name: className,
						image_name: imageName,
						image_tag: imageTag,
					});
				}
			}

			containerOptions.push(...namedOptions);
			const images = namedOptions.map(({ image_name, image_tag }) => ({
				name: image_name,
				image: image_tag,
			}));
			containerRuntimeOptions.set(
				className,
				images.length === 0 ? {} : { images }
			);
			continue;
		}

		if (container.image === undefined) {
			continue;
		}

		const className = resolveContainerClassName(container, exports);
		if (className === undefined) {
			continue;
		}

		const imageTag = getDevContainerImageName(
			className,
			requireContainerBuildId(containerBuildId)
		);
		containerRuntimeOptions.set(className, { imageName: imageTag });
		if (isDockerfile(container.image, configPath)) {
			containerOptions.push({
				dockerfile: container.image,
				image_build_context:
					container.image_build_context ?? path.dirname(container.image),
				image_vars: container.image_vars,
				class_name: className,
				image_tag: imageTag,
			});
		} else {
			containerOptions.push({
				image_uri: container.image,
				class_name: className,
				image_tag: imageTag,
			});
		}
	}

	return containerOptions.length === 0 && containerRuntimeOptions.size === 0
		? undefined
		: { containerOptions, containerRuntimeOptions };
}

/**
 * Builds the local image and runtime plan directly from parsed
 * `cloudflare.config.ts` Container configuration.
 *
 * @param options - Input Container definitions, Worker exports, project root,
 * build ID, and the configured compliance region, which selects the registry
 * for Durable Object images without a host.
 * @returns The image preparation and runtime plan, or `undefined` when no export links a Container.
 * @throws If a linked Container is missing or image preparation has no build ID.
 */
export function createContainerDevPlanForCfConfig(options: {
	containers: ParsedContainerConfig[];
	exports: ParsedWorkerConfig["exports"];
	root: string;
	containerBuildId?: string;
	complianceRegion?: ParsedSettings["complianceRegion"];
}): ContainerDevPlan | undefined {
	return createContainerPlanForCfConfig({
		containers: options.containers,
		exports: options.exports,
		containerDescription: "Container",
		createImagePlan: ({ image, className, imageName, jurisdictions }) => {
			const buildId = requireContainerBuildId(options.containerBuildId);
			const imageTag =
				imageName === undefined
					? getDevContainerImageName(className, buildId)
					: getNamedContainerImageTag(className, imageName, buildId);
			const resolvedImage = resolveInputContainerImage({
				image,
				root: options.root,
			});
			const containerOptionBase = {
				class_name: className,
				image_tag: imageTag,
				...(imageName === undefined ? {} : { image_name: imageName }),
			};
			return {
				reference: imageTag,
				containerOption:
					"reference" in resolvedImage
						? {
								...containerOptionBase,
								image_uri:
									imageName === undefined
										? resolvedImage.reference
										: getPullableDurableObjectImageReference(
												resolvedImage.reference,
												jurisdictions,
												() => getCfComplianceConfig(options.complianceRegion)
											),
							}
						: {
								...containerOptionBase,
								dockerfile: resolvedImage.dockerfile,
								image_build_context: resolvedImage.buildContext,
								image_vars: resolvedImage.buildVars,
							},
			};
		},
	});
}

/**
 * Builds Container runtime metadata directly from Build Output references.
 * Local references need no preparation; remote references also produce a
 * pull-only preparation option without generating a replacement tag.
 *
 * @param options - Parsed Container and Worker Build Output configuration, and
 * the configured compliance region, which selects the registry for Durable
 * Object images without a host.
 * @returns Runtime metadata keyed by Durable Object export, or `undefined` when none use Containers.
 * @throws If Build Output omits a Container referenced by a Worker export.
 */
export function createContainerPreviewPlanForCfConfig(options: {
	containers: ParsedBuildOutputContainerConfig[];
	exports: ParsedBuildOutputWorkerConfig["exports"];
	complianceRegion?: ParsedSettings["complianceRegion"];
}): ContainerDevPlan | undefined {
	return createContainerPlanForCfConfig({
		containers: options.containers,
		exports: options.exports,
		containerDescription: "Build Output Container",
		createImagePlan: ({ image, className, imageName, jurisdictions }) => {
			if (!("reference" in image)) {
				return { reference: image.localReference };
			}
			// The runtime uses the pulled reference itself, so resolve it first.
			const reference =
				imageName === undefined
					? image.reference
					: getPullableDurableObjectImageReference(
							image.reference,
							jurisdictions,
							() => getCfComplianceConfig(options.complianceRegion)
						);

			return {
				reference,
				containerOption: {
					image_uri: reference,
					image_tag: reference,
					class_name: className,
					...(imageName === undefined ? {} : { image_name: imageName }),
				},
			};
		},
	});
}

/**
 * Replaces the Container names on the Durable Object exports of parsed
 * `cloudflare.config.ts` or Build Output configuration with the runtime
 * options of the Containers' prepared images.
 *
 * @param options - Worker exports, the runtime options of their Container plan,
 *   and whether local Containers are enabled (defaults to `true`). When they
 *   are disabled, no export gets a Container, so `ctx.container` is
 *   `undefined` in every Durable Object.
 * @returns Exports accepted by Miniflare's native Worker config schema.
 * @throws If a Container-backed Durable Object export has no runtime options.
 */
export function createMiniflareExports(options: {
	exports: ContainerPlanExports;
	containerRuntimeOptions: Map<string, ContainerDevRuntimeOptions> | undefined;
	enableContainers?: boolean;
}): Record<string, MiniflareWorkerExport> {
	const workerExports: Record<string, MiniflareWorkerExport> = {};
	for (const [name, workerExport] of Object.entries(options.exports ?? {})) {
		if (workerExport.type === "durable-object" && "storage" in workerExport) {
			const containerName =
				options.enableContainers !== false && "container" in workerExport
					? workerExport.container
					: undefined;
			const container =
				containerName === undefined
					? undefined
					: options.containerRuntimeOptions?.get(name);
			assert(
				containerName === undefined || container !== undefined,
				`Expected runtime options for Container-backed Durable Object export "${name}".`
			);
			workerExports[name] = { ...workerExport, container };
		} else {
			workerExports[name] = workerExport;
		}
	}
	return workerExports;
}

function createContainerPlanForCfConfig<TImage>(options: {
	containers: ContainerPlanDefinition<TImage>[];
	exports: ContainerPlanExports;
	containerDescription: string;
	createImagePlan: (options: {
		image: TImage;
		className: string;
		/** Set for a Durable Object-managed Container's named images. */
		imageName?: string;
		/** The named image's `jurisdictions`. */
		jurisdictions?: readonly string[];
	}) => ContainerImagePlan;
}): ContainerDevPlan | undefined {
	const containersByName = indexContainersByName(options.containers);
	const containerOptions: ContainerDevOptions[] = [];
	const containerRuntimeOptions = new Map<string, ContainerDevRuntimeOptions>();

	for (const [className, containerName] of getContainerLinks(options.exports)) {
		const container = containersByName.get(containerName);
		if (container === undefined) {
			throw new Error(
				`Expected ${options.containerDescription} "${containerName}" referenced by Durable Object export "${className}" to be defined`
			);
		}

		if (container.schedulingPolicy === "durable-object") {
			const images = Object.entries(container.images ?? {}).map(
				([name, image]) => {
					const imagePlan = options.createImagePlan({
						image,
						className,
						jurisdictions: image.jurisdictions,
						imageName: name,
					});
					if (imagePlan.containerOption !== undefined) {
						containerOptions.push(imagePlan.containerOption);
					}
					return { name, image: imagePlan.reference };
				}
			);
			containerRuntimeOptions.set(
				className,
				images.length === 0 ? {} : { images }
			);
			continue;
		}

		const imagePlan = options.createImagePlan({
			image: container.image,
			className,
		});
		if (imagePlan.containerOption !== undefined) {
			containerOptions.push(imagePlan.containerOption);
		}
		containerRuntimeOptions.set(className, { imageName: imagePlan.reference });
	}

	return containerRuntimeOptions.size === 0
		? undefined
		: { containerOptions, containerRuntimeOptions };
}

function getContainerLinks(
	exports: ContainerPlanExports
): Array<[className: string, containerName: string]> {
	const links: Array<[className: string, containerName: string]> = [];
	for (const [className, workerExport] of Object.entries(exports ?? {})) {
		if (
			workerExport.type !== "durable-object" ||
			!("container" in workerExport) ||
			workerExport.container === undefined
		) {
			continue;
		}
		links.push([className, workerExport.container]);
	}
	return links;
}

function indexContainersByName<T extends { name: string }>(
	containers: T[]
): Map<string, T> {
	const containersByName = new Map<string, T>();
	for (const container of containers) {
		if (containersByName.has(container.name)) {
			throw new Error(`Duplicate Container name "${container.name}"`);
		}
		containersByName.set(container.name, container);
	}
	return containersByName;
}
