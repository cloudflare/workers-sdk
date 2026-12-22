import {
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	getCloudflareApiBaseUrl,
	resolveCfComplianceRegion,
} from "@cloudflare/workers-utils/compliance";
import { UserError } from "@cloudflare/workers-utils/errors";
import {
	isCloudflareRegistryImage,
	prepareContainerImagesForDev,
	resolveImageName,
} from "./images";
import { configureOpenAPIForContainerPull } from "./login";
import type { ContainerDevOptions, ViteLogger } from "./types";
import type { ParsedSettings } from "@cloudflare/config";
import type { ComplianceConfig } from "@cloudflare/workers-utils/compliance";

/**
 * Configures the Containers API client used to retrieve image pull credentials.
 *
 * @param accountId - Cloudflare account ID that owns the managed registry.
 * @param apiToken - API token used to request registry credentials.
 * @param complianceConfig - Compliance configuration used to select the API endpoint.
 * @returns No value.
 */
export function configureContainerPull(
	accountId: string,
	apiToken: string,
	complianceConfig?: ComplianceConfig
): void {
	configureOpenAPIForContainerPull(
		accountId,
		apiToken,
		getCloudflareApiBaseUrl(
			complianceConfig ?? COMPLIANCE_REGION_CONFIG_UNKNOWN
		)
	);
}

/**
 * Qualifies managed-registry image references with the selected Cloudflare
 * account before Docker pulls them.
 *
 * @param options - Planned images and registry settings.
 * @returns Container options with managed-registry image references qualified.
 */
export function normalizeContainerImageUris(options: {
	containerOptions: readonly ContainerDevOptions[];
	accountId: string;
	complianceConfig?: ComplianceConfig;
}): ContainerDevOptions[] {
	return options.containerOptions.map((containerOption) =>
		"image_uri" in containerOption &&
		isCloudflareRegistryImage(
			containerOption.image_uri,
			options.complianceConfig
		)
			? {
					...containerOption,
					image_uri: resolveImageName(
						options.accountId,
						containerOption.image_uri,
						options.complianceConfig
					),
				}
			: containerOption
	);
}

/**
 * Builds or pulls the images in a Cloudflare config Container development plan.
 *
 * @param options - Planned images, project settings, Docker executable, logger,
 *   the operation named when Docker is unavailable (defaults to `"running dev"`),
 *   and how to run without Docker, added to that error.
 * @returns A promise that resolves when every image is ready.
 */
export async function prepareContainerImagesForCfConfig(options: {
	dockerPath: string;
	containerOptions: ContainerDevOptions[];
	settings: ParsedSettings;
	logger: ViteLogger;
	operation?: string;
	dockerUnavailableHint?: string;
}): Promise<void> {
	// `CLOUDFLARE_COMPLIANCE_REGION` and `CLOUDFLARE_ACCOUNT_ID` take precedence
	// over the configured settings, as in `cf`
	const complianceConfig: ComplianceConfig = {
		compliance_region: resolveCfComplianceRegion(
			options.settings.complianceRegion
		),
	};
	let containerOptions = options.containerOptions;
	const hasCloudflareRegistryImages = containerOptions.some(
		(containerOption) =>
			"image_uri" in containerOption &&
			isCloudflareRegistryImage(containerOption.image_uri, complianceConfig)
	);

	if (hasCloudflareRegistryImages) {
		const apiToken = process.env.CLOUDFLARE_API_TOKEN;
		const accountId =
			process.env.CLOUDFLARE_ACCOUNT_ID || options.settings.accountId;

		if (!apiToken || !accountId) {
			throw new UserError(
				"To use images from the Cloudflare-managed registry, " +
					"set the CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID environment variables.\n" +
					"The API token requires Containers:Edit and Workers Scripts:Edit permissions.\n" +
					"Alternatively, use a Dockerfile that references the image via FROM.",
				{ telemetryMessage: false }
			);
		}

		configureContainerPull(accountId, apiToken, complianceConfig);
		containerOptions = normalizeContainerImageUris({
			containerOptions,
			accountId,
			complianceConfig,
		});
	}

	await prepareContainerImagesForDev({
		dockerPath: options.dockerPath,
		containerOptions,
		onContainerImagePreparationStart: () => {},
		onContainerImagePreparationEnd: () => {},
		logger: options.logger,
		complianceConfig,
		// TODO: containers-shared should not own this `cf` command. Remove the
		// hardcoded value once `cf` can provide it directly.
		registryConfigureCommand: "cf containers registries create",
		operation: options.operation,
		dockerUnavailableHint: options.dockerUnavailableHint,
	});
}
