import { describe, it, vi } from "vitest";
import { createOAuthFlow } from "../src/flow";
import type { OAuthFlowContext } from "../src/context";
import type { ComplianceConfig } from "@cloudflare/workers-utils";

function createTestContext(): OAuthFlowContext {
	return {
		logger: {
			debug: () => {},
			info: () => {},
			log: () => {},
			warn: () => {},
			error: () => {},
		},
		isNonInteractiveOrCI: () => false,
		openInBrowser: async () => {},
		hasEnvCredentials: () => false,
		clientId: "test-client-id",
		consent: {
			granted: { url: "https://example.com/granted" },
			denied: { url: "https://example.com/denied", error: "denied" },
		},
		cliDisplayName: "TestCLI",
		deviceLoginCommand: "testcli auth login --device",
		redirectUri: "http://localhost:9999/oauth/callback",
		storageFactory: () => ({
			read: () => undefined,
			write: () => {},
			clear: () => false,
			path: () => "<in-memory>",
		}),
		allowGlobalAuthKey: true,
		temporary: undefined,
	};
}

describe("OAuth login in the FedRAMP High compliance region", () => {
	it.for<{
		name: string;
		variable: string | undefined;
		complianceConfig: ComplianceConfig;
		source: string;
	}>([
		{
			name: "the environment variable",
			variable: "fedramp-high",
			complianceConfig: {},
			source: "`CLOUDFLARE_COMPLIANCE_REGION` environment variable",
		},
		{
			name: "the configuration property",
			variable: undefined,
			complianceConfig: { compliance_region: "fedramp_high" },
			source: "`compliance_region` configuration property",
		},
		{
			// cf passes the region it resolved from the variable as configured
			name: "the environment variable when it was resolved as configured",
			variable: "fedramp-high",
			complianceConfig: { compliance_region: "fedramp_high" },
			source: "`CLOUDFLARE_COMPLIANCE_REGION` environment variable",
		},
	])(
		"names $name as the source",
		async ({ variable, complianceConfig, source }, { expect }) => {
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", variable);
			const flow = createOAuthFlow(createTestContext());

			await expect(flow.login({ complianceConfig })).rejects.toThrow(
				`or remove the ${source}.`
			);
		}
	);
});
