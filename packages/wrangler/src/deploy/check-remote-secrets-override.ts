import { checkRemoteSecretsOverride as checkRemoteSecretsOverrideBase } from "@cloudflare/deploy-helpers";
import { requireAuth } from "../user";
import type { Config } from "@cloudflare/workers-utils/config";

export async function checkRemoteSecretsOverride(
	config: Config,
	scriptName: string,
	dispatchNamespace?: string
) {
	const accountId = await requireAuth(config);
	return checkRemoteSecretsOverrideBase(
		config,
		scriptName,
		accountId,
		dispatchNamespace
	);
}
