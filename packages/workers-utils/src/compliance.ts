import type { ComplianceConfig } from "./environment-variables/misc-variables";

export {
	COMPLIANCE_REGION_CONFIG_PUBLIC,
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	getCloudflareApiBaseUrl,
	getCloudflareContainerRegistry,
	getCloudflareComplianceRegion,
	getComplianceRegionSubdomain,
} from "./environment-variables/misc-variables";
export type { ComplianceConfig } from "./environment-variables/misc-variables";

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
 * Get the compliance region of a `cloudflare.config.ts` as a fallback for
 * `CLOUDFLARE_COMPLIANCE_REGION`, as in `cf`: it's only used when the
 * environment variable isn't set. Pass the result to Cloudflare API helpers
 * as the configured region.
 *
 * `getCloudflareComplianceRegion` throws when the environment variable and the
 * configured region differ. When the variable is set, no fallback is needed,
 * so this returns `undefined`, and the helpers use the variable and name it as
 * the source in their messages. The variable isn't validated here, so an
 * invalid value only fails where a region is used.
 *
 * @param region The config's `complianceRegion`.
 * @returns The region in `ComplianceConfig` form, or `undefined` when the
 * environment variable is set or no region is configured.
 */
export function getComplianceRegionFallback(
	region: "public" | "fedramp-high" | undefined
): ComplianceConfig["compliance_region"] {
	return process.env.CLOUDFLARE_COMPLIANCE_REGION === undefined
		? toApiComplianceRegion(region)
		: undefined;
}
