import { logger } from "../../shared/context";
import type { Binding } from "@cloudflare/workers-utils";

// Verifiers pin this origin in their trust policies, so it never changes.
const OIDC_ISSUER_ORIGIN = "https://oidc.cloudflare.com";

/**
 * Prints the issuer and subject that a verifier's trust policy names. The
 * subject is the Worker's immutable tag, which the deploy output doesn't
 * otherwise show. A Workload Authorization Grant is the same token under
 * another `typ`, so it has the same issuer and subject, and the heading says
 * which of the two the Worker's bindings issue.
 */
export function printOidcTokenIdentity(
	bindings: Record<string, Binding>,
	accountId: string | undefined,
	workerTag: string | null
) {
	// Checks the uploaded bindings, which a --var or secret of the same name replaces.
	let issuesTokens = false;
	let issuesGrants = false;
	for (const binding of Object.values(bindings)) {
		if (binding.type !== "oidc_token") {
			continue;
		}
		if (binding.typ === "oauth-wag+jwt") {
			issuesGrants = true;
		} else {
			issuesTokens = true;
		}
	}
	if (
		(!issuesTokens && !issuesGrants) ||
		accountId === undefined ||
		workerTag === null
	) {
		return;
	}
	const issued = [
		issuesTokens && "OIDC tokens",
		issuesGrants && "Workload Authorization Grants",
	]
		.filter(Boolean)
		.join(" and ");
	logger.log(`${issued} for this Worker:`);
	logger.log(`  Issuer:  ${OIDC_ISSUER_ORIGIN}/accounts/${accountId}`);
	logger.log(`  Subject: worker:${workerTag}`);
}
