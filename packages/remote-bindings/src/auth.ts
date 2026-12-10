import { createHash } from "node:crypto";
import type { RemoteBindingsAuth } from "./maybe-start-or-update-session";
import type { CloudflareAuth } from "@cloudflare/workers-auth/cf";

/**
 * Get the credentials for a remote bindings session from a cf or Wrangler auth
 * instance.
 *
 * The hook authenticates in the compliance region the session gets. The key
 * covers the profile, the configured account, `CLOUDFLARE_ACCOUNT_ID` and
 * `CLOUDFLARE_API_TOKEN`, so a session isn't reused with different
 * credentials. It leaves out the region, which
 * `maybeStartOrUpdateRemoteProxySession` compares itself. The key is hashed so
 * it holds no secret.
 *
 * @param options.profileDir Directory the auth profile was resolved from.
 * @param options.profile The resolved auth profile.
 * @param options.accountId The configured account ID, if any. The auth's rules
 * decide whether `CLOUDFLARE_ACCOUNT_ID` takes precedence over it.
 * @param options.getAuth Returns the auth instance for `profile`. It's called
 * each time the session needs credentials, not before.
 * @returns A hook resolving the account ID and API token, with a key
 * identifying those credentials.
 */
export function createRemoteBindingsAuth({
	profileDir,
	profile,
	accountId,
	getAuth,
}: {
	profileDir: string;
	profile: string;
	accountId: string | undefined;
	getAuth: () => Pick<CloudflareAuth, "requireAuth" | "requireApiToken">;
}): RemoteBindingsAuth {
	return {
		hook: async ({ complianceRegion }) => {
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
					process.env.CLOUDFLARE_ACCOUNT_ID,
					process.env.CLOUDFLARE_API_TOKEN,
				])
			)
			.digest("hex"),
	};
}
