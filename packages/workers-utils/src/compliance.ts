import { getCloudflareComplianceRegionFromEnv } from "./environment-variables/compliance-region";
import type { ComplianceConfig } from "./environment-variables/misc-variables";

export {
	COMPLIANCE_REGION_CONFIG_PUBLIC,
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	getCloudflareApiBaseUrl,
	getCloudflareContainerRegistries,
	getCloudflareContainerRegistry,
	getCloudflareContainerRegistryConfigMode,
	getCloudflareComplianceRegion,
	getComplianceRegionSubdomain,
	getContainerImageRegistryConfigs,
	isCloudflareContainerRegistry,
	JURISDICTIONAL_CLOUDFLARE_CONTAINER_REGISTRIES,
	splitContainerImageRegistry,
} from "./environment-variables/misc-variables";
export type {
	CloudflareContainerRegistryConfigMode,
	ComplianceConfig,
	ContainerRegistryConfig,
} from "./environment-variables/misc-variables";

/**
 * Converts the compliance region of a `cloudflare.config.ts` to the form that
 * Cloudflare's API and the Containers tooling take.
 *
 * @param region The config's `complianceRegion`.
 * @returns The same region in `ComplianceConfig` form.
 */
export function toApiComplianceRegion(
	region: "public" | "fedramp-high" | undefined
): ComplianceConfig["compliance_region"] {
	return region === "fedramp-high" ? "fedramp_high" : region;
}

/**
 * Resolve the compliance region with cf's rule: `CLOUDFLARE_COMPLIANCE_REGION`
 * takes precedence over the region in `cloudflare.config.ts`, which takes
 * precedence over `public`. Wrangler's rule, in `getCloudflareComplianceRegion`,
 * reports an error when they differ instead.
 *
 * Call it where a region is used, so an invalid variable only fails work that
 * needs one. The result can be passed to the API helpers as the configured
 * region: it's the variable's value whenever that's set, so they don't report
 * a conflict.
 *
 * @param region The config's `complianceRegion`.
 * @returns The region in `ComplianceConfig` form.
 */
export function resolveCfComplianceRegion(
	region: "public" | "fedramp-high" | undefined
): NonNullable<ComplianceConfig["compliance_region"]> {
	// The variable and `cloudflare.config.ts` both accept `fedramp-high`
	const resolved = getCloudflareComplianceRegionFromEnv() ?? region ?? "public";
	return resolved === "fedramp-high" ? "fedramp_high" : resolved;
}
