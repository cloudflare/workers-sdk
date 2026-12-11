import { getEnvironmentVariableFactory } from "./factory";

/**
 * Get `CLOUDFLARE_COMPLIANCE_REGION` as set. It can spell FedRAMP High
 * `fedramp_high` or `fedramp-high`, and any other value throws.
 *
 * This module isn't re-exported from the package root, so cf's resolver in
 * `compliance.ts` and Wrangler's helpers in `misc-variables.ts` can share the
 * reader without making it public.
 */
export const getCloudflareComplianceRegionFromEnv =
	getEnvironmentVariableFactory({
		variableName: "CLOUDFLARE_COMPLIANCE_REGION",
		choices: ["public", "fedramp_high", "fedramp-high"] as const,
	});
