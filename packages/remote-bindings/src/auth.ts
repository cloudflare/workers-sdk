import { createHash } from "node:crypto";
import type { RemoteBindingsAuth } from "./maybe-start-or-update-session";
import type { CloudflareAuth } from "@cloudflare/workers-auth/cf";
import type { ComplianceConfig } from "@cloudflare/workers-utils/compliance";

/**
 * Get the credentials for a remote bindings session from a cf or Wrangler auth
 * instance.
 *
 * The key covers the profile, the configured account and region, and
 * `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and
 * `CLOUDFLARE_COMPLIANCE_REGION`, so a session isn't reused with different
 * credentials. The key is hashed so it holds no secret.
 *
 * @param options.profileDir Directory the auth profile was resolved from.
 * @param options.profile The resolved auth profile.
 * @param options.accountId The configured account ID, if any. The auth's rules
 * decide whether `CLOUDFLARE_ACCOUNT_ID` takes precedence over it.
 * @param options.complianceRegion The configured compliance region, if any.
 * For a `cloudflare.config.ts`, it's from `getComplianceRegionFallback`, so
 * `undefined` when `CLOUDFLARE_COMPLIANCE_REGION` is set.
 * @param options.getAuth Returns the auth instance for `profile`. It's called
 * each time the session needs credentials, not before.
 * @returns A hook resolving the account ID and API token, with a key
 * identifying those credentials.
 */
export function createRemoteBindingsAuth({
	profileDir,
	profile,
	accountId,
	complianceRegion,
	getAuth,
}: {
	profileDir: string;
	profile: string;
	accountId: string | undefined;
	complianceRegion: ComplianceConfig["compliance_region"];
	getAuth: () => Pick<CloudflareAuth, "requireAuth" | "requireApiToken">;
}): RemoteBindingsAuth {
	return {
		hook: async () => {
			const auth = getAuth();
			return {
				accountId: await auth.requireAuth({
					...(accountId ? { account_id: accountId } : {}),
					...(complianceRegion ? { compliance_region: complianceRegion } : {}),
				}),
				apiToken: auth.requireApiToken(),
			};
		},
		key: createHash("sha256")
			.update(
				JSON.stringify([
					profileDir,
					profile,
					accountId,
					complianceRegion,
					process.env.CLOUDFLARE_ACCOUNT_ID,
					process.env.CLOUDFLARE_API_TOKEN,
					process.env.CLOUDFLARE_COMPLIANCE_REGION,
				])
			)
			.digest("hex"),
	};
}
