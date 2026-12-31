import assert from "node:assert";
import { setTimeout } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { updateStatus } from "@cloudflare/cli-shared-helpers";
import {
	ApplicationsService,
	ApiError,
	ContainerImagePreparationsService,
	ContainerImagePreparationStatus,
	createDurableObjectNamespaceResolver,
	extractContainerApiErrorDetails,
	formatContainerApiErrorDetail,
	isContainerApiAuthenticationError,
	listDurableObjects,
	pushImageIfChanged,
	resolveImageName,
	SchedulingPolicy,
} from "@cloudflare/containers-shared";
import {
	getCloudflareContainerRegistry,
	getContainerImageRegistryConfigs,
	getDockerPath,
	splitContainerImageRegistry,
	UserError,
} from "@cloudflare/workers-utils";
import {
	configFileName,
	getResolvedDurableObjectContainerApps,
	getDurableObjectClassNameToUseSQLiteMap,
	validateDurableObjectContainerApplications,
} from "@cloudflare/workers-utils/config";
import type {
	BuiltDurableObjectContainerImage,
	ContainerlessConfig,
} from "../../shared/types";
import type { ApiVersion } from "./versions-types";
import type {
	Application,
	CreateDurableObjectApplicationRequest,
	DurableObjectApplicationConfiguration,
} from "@cloudflare/containers-shared";
import type {
	Config,
	DurableObjectContainerApp,
	DurableObjectContainerImage,
	ResolvedDurableObjectContainerApp,
} from "@cloudflare/workers-utils/config";

const IMAGE_PREPARATION_POLL_INTERVAL_MS = 2_000;
const IMAGE_PREPARATION_TIMEOUT_MS = 15 * 60_000;

type DeployDurableObjectContainerApplicationsArgs = {
	dispatchNamespace?: string;
	versionId: string;
	accountId: string;
	scriptName: string;
	/** Version uploads may initialize a missing application, but never update one. */
	updateExisting?: boolean;
};

type PrepareDurableObjectContainerApplicationsArgs = {
	accountId: string | undefined;
	dispatchNamespace?: string;
	dryRun: boolean;
	scriptName: string;
	/** Version uploads cannot initialize applications without named images. */
	requireExistingImageLessApplications?: boolean;
	deployCommand?: string;
	versionsUploadCommand?: string;
};

export type DurableObjectContainerApplication = Pick<
	ResolvedDurableObjectContainerApp,
	"class_name" | "name"
>;

export type VersionedDurableObjectContainerApplication =
	DurableObjectContainerApplication & {
		namespaceId?: string;
	};

export type PreparedContainerImages = Record<string, Record<string, string>>;

type DurableObjectApplicationSettings = Pick<
	CreateDurableObjectApplicationRequest,
	"configuration" | "observability"
>;

type DurableObjectApplicationState = Pick<
	Application,
	"id" | "name" | "scheduling_policy" | "durable_objects" | "observability"
> & { configuration?: DurableObjectApplicationConfiguration };

function getApplicationSettings(
	container: DurableObjectContainerApp
): DurableObjectApplicationSettings {
	const flags = container.unsafe?.configuration?.experimental_flags;
	const configuration: DurableObjectApplicationConfiguration = {
		...(flags !== undefined && { experimental_flags: flags }),
		// The Containers API calls `ssh` `wrangler_ssh`.
		...(container.ssh !== undefined && { wrangler_ssh: container.ssh }),
		...(container.authorized_keys !== undefined && {
			authorized_keys: container.authorized_keys,
		}),
	};
	return {
		...(Object.keys(configuration).length > 0 && { configuration }),
		...(container.observability !== undefined && {
			observability: {
				logs: {
					enabled:
						container.observability.enabled === true ||
						container.observability.logs?.enabled === true,
				},
			},
		}),
	};
}

function normalizeFlags(flags: string[] = []): string[] {
	return [...new Set(flags)].sort();
}

/** Whether any explicitly configured application configuration differs from the existing one. */
function hasConfigurationChanged(
	configured: DurableObjectApplicationConfiguration,
	existing: DurableObjectApplicationConfiguration = {}
): boolean {
	return (
		(configured.experimental_flags !== undefined &&
			!isDeepStrictEqual(
				normalizeFlags(configured.experimental_flags),
				normalizeFlags(existing.experimental_flags)
			)) ||
		(configured.wrangler_ssh !== undefined &&
			!isDeepStrictEqual(configured.wrangler_ssh, existing.wrangler_ssh)) ||
		(configured.authorized_keys !== undefined &&
			!isDeepStrictEqual(configured.authorized_keys, existing.authorized_keys))
	);
}

function isRegistryImage(
	image: DurableObjectContainerImage
): image is Extract<DurableObjectContainerImage, { image: string }> {
	return typeof image.image === "string";
}

function toCreateApplicationRequest(
	{ name }: DurableObjectContainerApplication,
	namespaceId: string,
	settings: DurableObjectApplicationSettings = {}
): CreateDurableObjectApplicationRequest {
	return {
		name,
		scheduling_policy: SchedulingPolicy.DURABLE_OBJECT,
		durable_objects: { namespace_id: namespaceId },
		...settings,
	};
}

export async function createDurableObjectContainerApplication(
	application: DurableObjectContainerApplication,
	namespaceId: string
): Promise<void> {
	await ApplicationsService.createApplication(
		toCreateApplicationRequest(application, namespaceId)
	);
}

function getNamespaceId(
	version: ApiVersion,
	scriptName: string,
	className: string
): string | undefined {
	const binding = version.resources.bindings.find(
		(candidate) =>
			candidate.type === "durable_object_namespace" &&
			candidate.class_name === className &&
			(candidate.script_name === undefined ||
				candidate.script_name === scriptName)
	);
	return binding?.type === "durable_object_namespace"
		? binding.namespace_id
		: undefined;
}

function getDurableObjectContainerApplicationsFromVersion(
	version: ApiVersion,
	scriptName: string,
	containerClasses: Set<string | undefined>
): VersionedDurableObjectContainerApplication[] {
	const containers = version.resources.script_runtime.containers ?? [];
	return [...containerClasses].sort().flatMap((className) => {
		const matchingContainers = containers.filter(
			(container) => container.class_name === className
		);
		if (matchingContainers.length === 0) {
			return [];
		}
		const [container] = matchingContainers;
		if (
			typeof className !== "string" ||
			className.length === 0 ||
			matchingContainers.length !== 1 ||
			!container?.name
		) {
			throw new UserError(
				`Worker Version ${version.id} has invalid Durable Object-managed Container metadata for class "${className}".`,
				{
					telemetryMessage:
						"versions deploy invalid durable object container metadata",
				}
			);
		}

		return {
			class_name: className,
			name: container.name,
			namespaceId: getNamespaceId(version, scriptName, className),
		};
	});
}

/**
 * Read managed application identities from native images on selected Worker versions.
 *
 * Named images identify managed classes. Versions may add or remove images, but
 * must agree on those classes' names and known namespace IDs. Image-less classes
 * rely on applications provisioned by a normal deploy.
 * Application-wide settings are deliberately not read from local config or
 * restored with a Worker version.
 */
export function getVersionedDurableObjectContainerApplications(
	versions: ApiVersion[],
	scriptName: string
): VersionedDurableObjectContainerApplication[] {
	const containerClasses = new Set(
		versions.flatMap((version) =>
			(version.resources.script_runtime.containers ?? [])
				.filter((container) => Object.keys(container.images ?? {}).length > 0)
				.map((container) => container.class_name)
		)
	);
	const applicationsByVersion = versions.map((version) =>
		getDurableObjectContainerApplicationsFromVersion(
			version,
			scriptName,
			containerClasses
		)
	);
	const [firstApplications = []] = applicationsByVersion;
	const expectedDefinition = JSON.stringify(
		firstApplications.map(({ class_name, name }) => ({ class_name, name }))
	);

	for (let index = 1; index < applicationsByVersion.length; index++) {
		const applications = applicationsByVersion[index] ?? [];
		const definition = JSON.stringify(
			applications.map(({ class_name, name }) => ({ class_name, name }))
		);
		if (definition !== expectedDefinition) {
			throw new UserError(
				"All Worker Versions in a multi-version deployment must declare identical Durable Object-managed Container applications.",
				{
					telemetryMessage:
						"versions deploy inconsistent durable object container applications",
				}
			);
		}
	}

	return firstApplications.map((application, applicationIndex) => {
		const namespaceIds = new Set(
			applicationsByVersion
				.map((applications) => applications[applicationIndex]?.namespaceId)
				.filter((namespaceId): namespaceId is string => Boolean(namespaceId))
		);
		if (namespaceIds.size > 1) {
			throw new UserError(
				"All Worker Versions in a multi-version deployment must reference the same Durable Object namespaces for their Container applications.",
				{
					telemetryMessage:
						"versions deploy inconsistent durable object container namespaces",
				}
			);
		}

		return {
			...application,
			namespaceId: namespaceIds.values().next().value,
		};
	});
}

function validateApplicationIdentity(
	application: DurableObjectContainerApplication,
	namespaceId: string,
	existing: DurableObjectApplicationState
): void {
	if (
		existing.id !== namespaceId ||
		existing.durable_objects?.namespace_id !== namespaceId ||
		existing.scheduling_policy !== SchedulingPolicy.DURABLE_OBJECT ||
		existing.name !== application.name
	) {
		throw new UserError(
			`The application for Durable Object namespace "${namespaceId}" does not match Container "${application.name}". The existing name, namespace, and scheduling policy must match before its settings can be applied.`,
			{
				telemetryMessage:
					"durable object container application identity mismatch",
			}
		);
	}
}

/**
 * Require existing applications for version uploads without named images.
 * These versions carry no managed-policy discriminator, so versions deploy
 * cannot initialize their applications. A normal deploy must provision them first.
 */
export async function validateImageLessContainerApplicationsForUpload(
	config: ContainerlessConfig,
	containers: DurableObjectContainerApp[],
	{
		accountId,
		scriptName,
		deployCommand,
		versionsUploadCommand,
	}: {
		accountId: string;
		scriptName: string;
		deployCommand: string;
		versionsUploadCommand: string;
	}
): Promise<void> {
	const imageLessContainers = getResolvedDurableObjectContainerApps(
		containers,
		config.exports
	).filter((container) => Object.keys(container.images ?? {}).length === 0);
	if (imageLessContainers.length === 0) {
		return;
	}
	const namespaces = await listDurableObjects(config, accountId);
	for (const container of imageLessContainers) {
		const namespace = namespaces.find(
			(candidate) =>
				candidate.class === container.class_name &&
				candidate.script === scriptName &&
				candidate.preview === undefined &&
				candidate.dispatch_namespace === undefined
		);
		let existing: DurableObjectApplicationState | undefined;
		if (namespace !== undefined) {
			try {
				existing = await ApplicationsService.getApplication(namespace.id);
			} catch (error) {
				if (!(error instanceof ApiError) || error.status !== 404) {
					throw error;
				}
			}
		}
		if (namespace === undefined || existing === undefined) {
			throw new UserError(
				`Container "${container.name}" has no named images and has not been provisioned. Run \`${deployCommand}\` to create its Durable Object-managed application before using \`${versionsUploadCommand}\`, or configure at least one named image.`,
				{
					telemetryMessage:
						"versions upload image less container application missing",
				}
			);
		}
		validateApplicationIdentity(container, namespace.id, existing);
	}
}

async function applyApplication(
	application: DurableObjectContainerApplication,
	namespaceId: string,
	settings: DurableObjectApplicationSettings = {},
	updateExisting = false
): Promise<void> {
	let existing: DurableObjectApplicationState;
	try {
		existing = await ApplicationsService.getApplication(namespaceId);
	} catch (error) {
		if (!(error instanceof ApiError) || error.status !== 404) {
			throw error;
		}
		await ApplicationsService.createApplication(
			toCreateApplicationRequest(application, namespaceId, settings)
		);
		return;
	}

	validateApplicationIdentity(application, namespaceId, existing);
	if (!updateExisting) {
		return;
	}

	const patch: DurableObjectApplicationSettings = {};
	if (
		settings.configuration !== undefined &&
		hasConfigurationChanged(settings.configuration, existing.configuration)
	) {
		patch.configuration = settings.configuration;
	}
	if (
		settings.observability !== undefined &&
		!isDeepStrictEqual(settings.observability, existing.observability)
	) {
		patch.observability = settings.observability;
	}
	if (Object.keys(patch).length > 0) {
		await ApplicationsService.modifyApplication(namespaceId, patch);
	}
}

/** Resolve every versioned application's namespace without creating applications. */
export async function resolveVersionedDurableObjectContainerApplications(
	config: Config,
	{
		applications,
		accountId,
		scriptName,
		allowMissingNamespaces = false,
	}: {
		applications: VersionedDurableObjectContainerApplication[];
		accountId: string;
		scriptName: string;
		allowMissingNamespaces?: boolean;
	}
): Promise<VersionedDurableObjectContainerApplication[]> {
	if (applications.length === 0) {
		return [];
	}

	const namespaces = applications.some(
		(application) => application.namespaceId === undefined
	)
		? await listDurableObjects(config, accountId)
		: [];
	return applications.map((application) => {
		const namespaceId =
			application.namespaceId ??
			namespaces.find(
				(namespace) =>
					namespace.class === application.class_name &&
					namespace.script === scriptName &&
					namespace.preview === undefined &&
					namespace.dispatch_namespace === undefined
			)?.id;
		if (namespaceId === undefined) {
			if (allowMissingNamespaces) {
				return application;
			}
			throw new UserError(
				`Could not deploy Durable Object-managed Container application "${application.name}" because class "${application.class_name}" has no namespace after the Worker Version was deployed.`,
				{
					telemetryMessage:
						"versions deploy durable object container namespace missing",
				}
			);
		}
		return { ...application, namespaceId };
	});
}

/**
 * Ensure selected versions have applications after every namespace is resolved.
 *
 * Existing settings are preserved. Missing applications are created with API
 * defaults, so rolling back a Worker never rolls back application-wide settings.
 */
export async function deployVersionedDurableObjectContainerApplications(
	config: Config,
	args: {
		applications: VersionedDurableObjectContainerApplication[];
		accountId: string;
		scriptName: string;
	}
): Promise<void> {
	if (args.applications.length === 0) {
		return;
	}
	const applications = await resolveVersionedDurableObjectContainerApplications(
		config,
		args
	);
	for (const application of applications) {
		// The strict resolution above checks the whole set before any mutation.
		if (application.namespaceId !== undefined) {
			await applyApplication(application, application.namespaceId);
		}
	}
}

function getBuiltImage(
	container: ResolvedDurableObjectContainerApp,
	imageName: string,
	builtImages: BuiltDurableObjectContainerImage[]
): BuiltDurableObjectContainerImage {
	const builtImage = builtImages.find(
		(candidate) =>
			candidate.className === container.class_name &&
			candidate.imageName === imageName
	);
	if (builtImage === undefined) {
		throw new Error(
			`Container image "${imageName}" for Durable Object class "${container.class_name}" was not built before upload.`
		);
	}
	return builtImage;
}

/**
 * Push a built image to, or resolve a prebuilt image in, the registry of each
 * of the image's `jurisdictions`.
 *
 * @returns One full image reference per distinct registry.
 */
async function pushOrResolveImage(
	config: ContainerlessConfig,
	container: ResolvedDurableObjectContainerApp,
	imageName: string,
	imageConfig: DurableObjectContainerImage,
	builtImages: BuiltDurableObjectContainerImage[],
	dryRun: boolean,
	accountId: string | undefined
): Promise<string[]> {
	const registryConfigs = getContainerImageRegistryConfigs(
		config,
		imageConfig.jurisdictions
	);
	if (isRegistryImage(imageConfig)) {
		if (dryRun) {
			return [imageConfig.image];
		}
		assert(accountId, "Expected accountId to resolve container image name");
		const { registry, path } = splitContainerImageRegistry(imageConfig.image);
		// Without `jurisdictions`, the image stays in whichever managed registry
		// it names.
		if (imageConfig.jurisdictions === undefined && registry !== undefined) {
			return [resolveImageName(accountId, imageConfig.image, config)];
		}
		// Otherwise it names one of the image's registries or none.
		return registryConfigs.map((registryConfig) =>
			resolveImageName(
				accountId,
				`${getCloudflareContainerRegistry(registryConfig)}/${path}`,
				registryConfig
			)
		);
	}

	const builtImage = getBuiltImage(container, imageName, builtImages);
	if (dryRun) {
		return [builtImage.localTag];
	}

	try {
		const imageRefs: string[] = [];
		for (const registryConfig of registryConfigs) {
			const imageRef = await pushImageIfChanged({
				pathToDocker: getDockerPath(),
				sourceTag: builtImage.localTag,
				targetTag: builtImage.localTag,
				accountId,
				complianceConfig: registryConfig,
				// Leave cleanup to the caller's complete upload workflow.
				cleanupSourceTag: false,
			});
			imageRefs.push(
				"remoteDigest" in imageRef ? imageRef.remoteDigest : imageRef.newTag
			);
		}

		return imageRefs;
	} catch (error) {
		if (error instanceof Error) {
			throw new UserError(error.message, {
				cause: error,
				telemetryMessage: "durable object container image push failed",
			});
		}
		throw new UserError("An unknown error occurred", {
			telemetryMessage: "durable object container image push failed",
		});
	}
}

/**
 * Choose the reference the Worker upload names for an image. An image in one
 * registry keeps its full reference. An image in several registries is named
 * without a registry host, so each Container pulls it from the registry of its
 * own jurisdiction.
 *
 * @param imageName - The image's name in the configuration.
 * @param images - One full reference per registry the image is in.
 * @returns The reference to upload.
 */
function getUploadImageReference(imageName: string, images: string[]): string {
	const [image, ...otherImages] = images;
	assert(image, `Expected an image reference for ${imageName}`);
	if (otherImages.length === 0) {
		return image;
	}

	const paths = new Set(
		images.map(
			(registryImage) => splitContainerImageRegistry(registryImage).path
		)
	);
	const [path] = paths;
	if (paths.size !== 1 || path === undefined) {
		throw new UserError(
			`The container image "${imageName}" must have the same digest in each of its registries, but has:\n${images.map((registryImage) => `  ${registryImage}`).join("\n")}`,
			{
				telemetryMessage:
					"durable object container image digests differ across registries",
			}
		);
	}
	return path;
}

function toImagePreparationApiError(error: ApiError): Error {
	const details = extractContainerApiErrorDetails(error);
	const detail = formatContainerApiErrorDetail(details);

	if (isContainerApiAuthenticationError(error)) {
		return new UserError(
			`Failed to prepare container image: authentication or authorization failed${detail ? ` (${detail})` : ""}. Ensure your credentials or API token have the "Workers Containers Write" permission.`,
			{
				cause: error,
				telemetryMessage:
					"durable object container image preparation unauthorized",
			}
		);
	}

	if (error.status === 403) {
		return new UserError(
			detail
				? `Failed to prepare container image (HTTP 403): ${detail}`
				: "Failed to prepare container image: the request was forbidden (HTTP 403).",
			{
				cause: error,
				telemetryMessage:
					"durable object container image preparation forbidden",
			}
		);
	}

	if (error.status >= 400 && error.status < 500) {
		return new UserError(
			`Failed to prepare container image (HTTP ${error.status}): ${detail ?? error.message}`,
			{
				cause: error,
				telemetryMessage: "durable object container image preparation invalid",
			}
		);
	}

	return new Error(
		`Failed to prepare container image (HTTP ${error.status}): ${detail ?? error.message}`,
		{ cause: error }
	);
}

async function waitForImagePreparation(image: string): Promise<void> {
	const deadline = Date.now() + IMAGE_PREPARATION_TIMEOUT_MS;

	while (Date.now() < deadline) {
		let preparation;
		try {
			preparation =
				await ContainerImagePreparationsService.prepareContainerImage({
					image,
				});
		} catch (error) {
			if (error instanceof ApiError) {
				throw toImagePreparationApiError(error);
			}
			throw error;
		}
		switch (preparation.status) {
			case ContainerImagePreparationStatus.READY:
				return;
			case ContainerImagePreparationStatus.ERROR:
				throw new UserError(
					preparation.reason ?? "Container image preparation failed",
					{
						telemetryMessage:
							"durable object container image preparation failed",
					}
				);
			case ContainerImagePreparationStatus.PENDING:
				await setTimeout(IMAGE_PREPARATION_POLL_INTERVAL_MS);
				break;
			default:
				throw new UserError(
					`Container image preparation returned an unsupported status: ${String(preparation.status)}`,
					{
						telemetryMessage:
							"durable object container image preparation unsupported status",
					}
				);
		}
	}

	throw new UserError(
		"Timed out while preparing the container image on Cloudflare's network.",
		{
			telemetryMessage: "durable object container image preparation timed out",
		}
	);
}

/** Validate managed classes and prepare their named images before Worker upload. */
export async function prepareDurableObjectContainerApplications(
	config: ContainerlessConfig,
	durableObjectContainerConfig: DurableObjectContainerApp[],
	builtImages: BuiltDurableObjectContainerImage[],
	{
		accountId,
		dryRun,
		scriptName,
		dispatchNamespace,
		requireExistingImageLessApplications = false,
		deployCommand,
		versionsUploadCommand,
	}: PrepareDurableObjectContainerApplicationsArgs
): Promise<PreparedContainerImages> {
	validateDurableObjectContainerApplications(
		{ ...config, name: scriptName },
		durableObjectContainerConfig,
		configFileName(config.configPath, config.userConfigPath)
	);
	const managedContainers = getResolvedDurableObjectContainerApps(
		durableObjectContainerConfig,
		config.exports
	);
	if (!dryRun) {
		assert(accountId, "Expected accountId to prepare container applications");
		const storageByClass = getDurableObjectClassNameToUseSQLiteMap(
			config.migrations,
			config.exports
		);
		const unknownStorage = managedContainers.filter(
			(container) => storageByClass.get(container.class_name) === undefined
		);
		if (unknownStorage.length > 0) {
			const namespaces = await listDurableObjects(config, accountId);
			for (const container of unknownStorage) {
				if (
					namespaces.some(
						(namespace) =>
							namespace.class === container.class_name &&
							namespace.script === scriptName &&
							namespace.preview === undefined &&
							namespace.dispatch_namespace === dispatchNamespace &&
							namespace.use_sqlite === false
					)
				) {
					throw new UserError(
						`The container ${container.name} references Durable Object class ${container.class_name}, which uses the legacy KV storage backend. Durable Object-managed Containers require SQLite-backed Durable Objects.`,
						{
							telemetryMessage:
								"durable object container class uses legacy storage",
						}
					);
				}
			}
		}
	}

	if (!dryRun && requireExistingImageLessApplications) {
		assert(accountId);
		assert(deployCommand, "Expected deploy command for versions upload");
		assert(
			versionsUploadCommand,
			"Expected versions upload command for versions upload"
		);
		await validateImageLessContainerApplicationsForUpload(
			config,
			durableObjectContainerConfig,
			{ accountId, scriptName, deployCommand, versionsUploadCommand }
		);
	}

	const containers = managedContainers.filter(
		(container) => Object.keys(container.images ?? {}).length > 0
	);
	if (containers.length === 0) {
		return {};
	}

	const imagesByClass: [string, Record<string, string>][] = [];
	const preparedImages = new Map<string, string>();
	for (const container of containers) {
		const classImages: [string, string][] = [];
		for (const [imageName, imageConfig] of Object.entries(
			container.images ?? {}
		)) {
			// One local tag or reference can be bound for different registries.
			const source = JSON.stringify([
				isRegistryImage(imageConfig)
					? `image:${imageConfig.image}`
					: `built:${getBuiltImage(container, imageName, builtImages).localTag}`,
				getContainerImageRegistryConfigs(config, imageConfig.jurisdictions).map(
					(registryConfig) => getCloudflareContainerRegistry(registryConfig)
				),
			]);
			let image = preparedImages.get(source);
			if (image === undefined) {
				const images = await pushOrResolveImage(
					config,
					container,
					imageName,
					imageConfig,
					builtImages,
					dryRun,
					accountId
				);

				if (!dryRun) {
					for (const registryImage of images) {
						const imageLine = `  ${registryImage}`;
						updateStatus(
							`Preparing ${imageName} for Cloudflare Containers\n${imageLine}`
						);
						await waitForImagePreparation(registryImage);
						updateStatus(`${imageName} is ready to run\n${imageLine}`);
					}
				}
				image = getUploadImageReference(imageName, images);
				preparedImages.set(source, image);
			}

			classImages.push([imageName, image]);
		}
		imagesByClass.push([container.class_name, Object.fromEntries(classImages)]);
	}

	return Object.fromEntries(imagesByClass);
}

/**
 * Apply explicit application settings after an uploaded Worker's namespaces exist.
 *
 * Resolve all namespaces before writing. Normal deployments initialize missing
 * applications and patch supplied changes; `updateExisting: false` makes version
 * uploads create-only. Omitted settings and root Worker observability are ignored.
 */
export async function deployDurableObjectContainerApplications(
	config: ContainerlessConfig,
	durableObjectContainerConfig: DurableObjectContainerApp[],
	{
		versionId,
		accountId,
		scriptName,
		dispatchNamespace,
		updateExisting = true,
	}: DeployDurableObjectContainerApplicationsArgs
): Promise<void> {
	const containers = getResolvedDurableObjectContainerApps(
		durableObjectContainerConfig,
		config.exports
	);
	if (containers.length === 0) {
		return;
	}

	const resolveNamespaceId = createDurableObjectNamespaceResolver(config, {
		versionId,
		accountId,
		scriptName,
		dispatchNamespace,
	});

	// Resolve the entire set before creating any applications.
	const applications = [];
	for (const container of containers) {
		applications.push({
			container,
			namespaceId: await resolveNamespaceId(container.class_name),
		});
	}
	for (const { container, namespaceId } of applications) {
		await applyApplication(
			container,
			namespaceId,
			getApplicationSettings(container),
			updateExisting
		);
	}
}
