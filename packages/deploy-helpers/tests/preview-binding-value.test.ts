import { normalizeAndValidateConfig } from "@cloudflare/workers-utils/config";
import { describe, it } from "vitest";
import {
	extractBuildOutputBindings,
	extractConfigBindings,
	getBindingValue,
} from "../src/preview/shared";

describe("preview variable bindings", () => {
	it("preserves string-valued JSON separately from plain text", ({
		expect,
	}) => {
		const bindings = { vars: { TEXT: "hello" }, json_vars: { JSON: "hello" } };
		const { config } = normalizeAndValidateConfig(
			{ previews: bindings },
			undefined,
			undefined,
			{}
		);
		const expected = {
			TEXT: { type: "plain_text", text: "hello" },
			JSON: { type: "json", json: "hello" },
		};

		expect(extractConfigBindings(config)).toEqual(expected);
		expect(extractBuildOutputBindings(bindings)).toEqual(expected);
	});
});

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
