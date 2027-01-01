import { logger } from "../../shared/context";
import type { Binding } from "@cloudflare/workers-utils";

// Verifiers pin this origin in their trust policies, so it never changes.
const OIDC_ISSUER_ORIGIN = "https://oidc.cloudflare.com";

const FEDERATED_CREDENTIALS_DOCS =
	"https://developers.cloudflare.com/workers/configuration/federated-credentials/";

type FederatedCredentialBinding = Extract<
	Binding,
	{ type: "federated_credential" }
>;

/**
 * Prints the issuer and subject that a verifier's trust policy names, for
 * `oidc_tokens` and for federated credential bindings. The subject is the
 * Worker's immutable tag, which the deploy output doesn't otherwise show.
 */
export function printOidcIdentity(
	bindings: Record<string, Binding>,
	accountId: string | undefined,
	workerTag: string | null
) {
	if (accountId === undefined || workerTag === null) {
		return;
	}
	const accountIssuer = `${OIDC_ISSUER_ORIGIN}/accounts/${accountId}`;
	const subject = `worker:${workerTag}`;

	// Checks the uploaded bindings, which a --var or secret of the same name replaces.
	const values = Object.entries(bindings);
	if (values.some(([, binding]) => binding.type === "oidc_token")) {
		logger.log("OIDC tokens for this Worker:");
		logger.log(`  Issuer:  ${accountIssuer}`);
		logger.log(`  Subject: ${subject}`);
	}

	const federated = values.filter(
		(entry): entry is [string, FederatedCredentialBinding] =>
			entry[1].type === "federated_credential"
	);
	if (federated.length === 0) {
		return;
	}
	const issuer = `${accountIssuer}/federated`;
	logger.log("Federated credentials for this Worker:");
	logger.log(`  Issuer:  ${issuer}`);
	logger.log(`  Subject: ${subject}`);
	logger.log(
		"  Trust only this issuer for these bindings, not the oidc_tokens one."
	);
	for (const [name, binding] of federated) {
		for (const line of trustHints(name, binding, issuer, subject)) {
			logger.log(`  ${line}`);
		}
	}
	logger.log(`  Setup: ${FEDERATED_CREDENTIALS_DOCS}`);
}

// Mirrors the API's default audiences; keep in sync if they change.
function defaultAudience(binding: FederatedCredentialBinding): string {
	switch (binding.provider) {
		case "aws":
			return "sts.amazonaws.com";
		case "gcp":
			return `https://iam.googleapis.com/${binding.workload_identity_provider}`;
		case "anthropic":
			return "https://api.anthropic.com";
		case "openai":
			return "https://api.openai.com/v1";
		case "azure":
			return "api://AzureADTokenExchange";
	}
}

// The Worker-specific values for each provider's trust setup; the docs have the rest.
function trustHints(
	name: string,
	binding: FederatedCredentialBinding,
	issuer: string,
	subject: string
): string[] {
	const audience = binding.audience ?? defaultAudience(binding);
	const heading = `env.${name} (${binding.provider}):`;
	switch (binding.provider) {
		case "aws": {
			const key = issuer.replace(/^https:\/\//, "");
			return [
				`${heading} IAM OIDC provider for the issuer with audience ${audience}; role trust policy conditions:`,
				`  "${key}:aud": "${audience}"`,
				`  "${key}:sub": "${subject}"`,
				`  "sts:RoleAuthorizedByIdp": "true"`,
			];
		}
		case "gcp":
			return [
				`${heading} pool provider for the issuer, allowing audience ${audience}; attribute condition:`,
				`  assertion.sub == '${subject}' && assertion.execution == 'deployed'`,
			];
		case "anthropic":
			return [
				`${heading} registered issuer; federation rule with expected audience ${audience}, exact subject and condition:`,
				`  ${subject}`,
				`  claims.execution == "deployed"`,
			];
		case "openai":
			return [
				`${heading} workload identity provider for the issuer with audience ${audience}; federation rule claims:`,
				`  "sub": "${subject}", "execution": "deployed"`,
			];
		// Entra has no claim conditions for other issuers; the exact subject already excludes Previews and remote dev.
		case "azure":
			return [
				`${heading} federated credential on app ${binding.client_id} in tenant ${binding.tenant_id}, with the issuer, audience ${audience} and exact subject:`,
				`  ${subject}`,
			];
	}
}
