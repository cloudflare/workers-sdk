import { describe, it } from "vitest";
import { getBindingValue } from "../src/preview/shared";

describe("getBindingValue", () => {
	it("shows an OIDC token binding's audience", ({ expect }) => {
		expect(
			getBindingValue({
				type: "oidc_token",
				audience: "https://api.example.com",
			})
		).toBe("https://api.example.com");
	});

	it("shows an OIDC token binding's alg after its audience", ({ expect }) => {
		expect(
			getBindingValue({
				type: "oidc_token",
				audience: "api://AzureADTokenExchange",
				alg: "RS256",
			})
		).toBe("api://AzureADTokenExchange, RS256");
	});

	it("shows an OIDC token binding's typ after its audience and alg", ({
		expect,
	}) => {
		expect(
			getBindingValue({
				type: "oidc_token",
				audience: "https://auth.example.com",
				typ: "oauth-wag+jwt",
			})
		).toBe("https://auth.example.com, oauth-wag+jwt");
		expect(
			getBindingValue({
				type: "oidc_token",
				audience: "https://auth.example.com",
				alg: "RS256",
				typ: "oauth-wag+jwt",
			})
		).toBe("https://auth.example.com, RS256, oauth-wag+jwt");
	});

	it.for([
		[
			{
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/orders-worker",
				region: "eu-west-1",
			},
			"aws, arn:aws:iam::123456789012:role/orders-worker",
		],
		[
			{
				provider: "gcp",
				workload_identity_provider:
					"projects/1/locations/global/workloadIdentityPools/workers/providers/cloudflare",
			},
			"gcp, projects/1/locations/global/workloadIdentityPools/workers/providers/cloudflare",
		],
		[
			{
				provider: "anthropic",
				organization_id: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
				federation_rule_id: "fdrl_01AbCdEfGh",
			},
			"anthropic, fdrl_01AbCdEfGh",
		],
	] as const)(
		"shows a federated credential binding's provider and target: %j",
		([fields, value], { expect }) => {
			expect(getBindingValue({ type: "federated_credential", ...fields })).toBe(
				value
			);
		}
	);
});
