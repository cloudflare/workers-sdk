import { inputPrompt } from "@cloudflare/cli-shared-helpers/interactive";
import { createRemoteBindingsAuth } from "@cloudflare/remote-bindings/auth";
import {
	createCfAuth,
	createCfProfileStore,
} from "@cloudflare/workers-auth/cf";
import { isNonInteractiveOrCI } from "@cloudflare/workers-utils";
import { version as packageVersion } from "../package.json";
import type { RemoteBindingsAuth } from "@cloudflare/remote-bindings";
import type { AuthContext, CloudflareAuth } from "@cloudflare/workers-auth/cf";
import type { Logger } from "@cloudflare/workers-utils";

class AccountSelectionUnavailable extends Error {
	constructor() {
		super("Cannot select an account in a non-interactive context.");
	}
}

/**
 * Set up cf authentication using an already-resolved profile.
 *
 * @param profile The cf auth profile.
 * @param logger Logger for the auth flow.
 * @returns The cf authentication.
 */
function createAuthForProfile(profile: string, logger: Logger): CloudflareAuth {
	const context = {
		logger,
		userAgent: `platform-proxy/${packageVersion}`,
		async prompt(question: string) {
			if (isNonInteractiveOrCI()) {
				throw new AccountSelectionUnavailable();
			}
			return inputPrompt<string>({
				type: "text",
				question,
				label: "Answer",
				throwOnError: true,
			});
		},
		async select(
			question: string,
			options: { choices: { title: string; value: string }[] }
		) {
			if (isNonInteractiveOrCI()) {
				throw new AccountSelectionUnavailable();
			}
			return inputPrompt<string>({
				type: "select",
				question,
				label: "Account",
				options: options.choices.map((choice) => ({
					label: choice.title,
					value: choice.value,
				})),
				throwOnError: true,
			});
		},
		isNoDefaultValueProvidedError: (error: unknown) =>
			error instanceof AccountSelectionUnavailable,
	} satisfies AuthContext;
	const auth = createCfAuth(context);
	auth.setProfile(profile);
	return auth;
}

/**
 * Get the cf credentials for a `cloudflare.config.ts` remote bindings session.
 *
 * @param profileDir Directory used to resolve the cf auth profile.
 * @param accountId The configured account ID, if any.
 * `CLOUDFLARE_ACCOUNT_ID` takes precedence over it.
 * @param logger Logger for the auth flow.
 * @returns A hook resolving the account ID and API token, with a key
 * identifying those credentials.
 */
export function getRemoteBindingsAuth(
	profileDir: string,
	accountId: string | undefined,
	logger: Logger
): RemoteBindingsAuth {
	const profile = createCfProfileStore({ logger }).resolve({ cwd: profileDir });
	let auth: CloudflareAuth | undefined;
	return createRemoteBindingsAuth({
		profileDir,
		profile,
		accountId,
		getAuth: () => (auth ??= createAuthForProfile(profile, logger)),
	});
}
