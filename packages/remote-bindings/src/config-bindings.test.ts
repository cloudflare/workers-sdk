import { describe, test } from "vitest";
import { getRemoteBindings } from "./config-bindings";

describe("getRemoteBindings", () => {
	test("maps supported remote bindings", ({ expect }) => {
		expect(
			getRemoteBindings({
				env: {
					ANALYTICS: {
						type: "analytics-sql",
						dev: { remote: true },
					},
					K2: {
						type: "k2",
						id: "0123456789abcdef0123456789abcdef",
					},
					HYPERDRIVE: {
						type: "hyperdrive",
						id: "hyperdrive-id",
						dev: { remote: true },
					},
					RTK: {
						type: "realtime-kit",
						id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
						dev: { remote: true },
					},
					OTLP: {
						type: "otlp",
						dev: { remote: true },
					},
					AWS_TOKEN: {
						type: "oidc-token",
						audience: "sts.amazonaws.com",
						alg: "RS256",
						dev: { remote: true },
					},
				},
			})
		).toEqual({
			ANALYTICS: {
				type: "analytics",
				remote: true,
			},
			K2: {
				type: "k2",
				stream: "0123456789abcdef0123456789abcdef",
				remote: undefined,
			},
			HYPERDRIVE: {
				type: "hyperdrive",
				id: "hyperdrive-id",
				remote: true,
			},
			RTK: {
				type: "realtimekit",
				app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
				remote: true,
			},
			OTLP: {
				type: "otlp",
				remote: true,
			},
			AWS_TOKEN: {
				type: "oidc_token",
				audience: "sts.amazonaws.com",
				alg: "RS256",
				remote: true,
			},
		});
	});

	test("maps each federated credential provider's options", ({ expect }) => {
		expect(
			getRemoteBindings({
				env: {
					ORDERS_AWS: {
						type: "federated-credential",
						provider: "aws",
						roleArn: "arn:aws:iam::123456789012:role/orders-worker",
						region: "eu-west-1",
						dev: { remote: true },
					},
					ORDERS_RUN: {
						type: "federated-credential",
						provider: "gcp",
						workloadIdentityProvider:
							"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
						serviceAccount: "orders@my-project.iam.gserviceaccount.com",
						targetUrl: "https://orders-123.us-central1.run.app",
						audience: "https://example.com/run",
						dev: { remote: true },
					},
					CLAUDE: {
						type: "federated-credential",
						provider: "anthropic",
						organizationId: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
						federationRuleId: "fdrl_01AbCdEfGh",
						workspaceId: "wrkspc_01AbCdEfGh",
					},
					OPENAI: {
						type: "federated-credential",
						provider: "openai",
						identityProviderId: "idp_abc123",
						serviceAccountId: "svcacct_abc123",
						dev: { remote: false },
					},
					GRAPH: {
						type: "federated-credential",
						provider: "azure",
						tenantId: "cc96b2d2-d808-4ff0-a6c0-cdeecde33a9c",
						clientId: "0f5b2c1d-3e4a-4b6c-8d7e-9f0a1b2c3d4e",
						dev: { remote: true },
					},
				},
			})
		).toEqual({
			ORDERS_AWS: {
				type: "federated_credential",
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/orders-worker",
				region: "eu-west-1",
				audience: undefined,
				remote: true,
			},
			ORDERS_RUN: {
				type: "federated_credential",
				provider: "gcp",
				workload_identity_provider:
					"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
				service_account: "orders@my-project.iam.gserviceaccount.com",
				scopes: undefined,
				subject: undefined,
				target_url: "https://orders-123.us-central1.run.app",
				audience: "https://example.com/run",
				remote: true,
			},
			CLAUDE: {
				type: "federated_credential",
				provider: "anthropic",
				organization_id: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
				federation_rule_id: "fdrl_01AbCdEfGh",
				service_account_id: undefined,
				workspace_id: "wrkspc_01AbCdEfGh",
				audience: undefined,
				remote: undefined,
			},
			OPENAI: {
				type: "federated_credential",
				provider: "openai",
				identity_provider_id: "idp_abc123",
				service_account_id: "svcacct_abc123",
				audience: undefined,
				remote: false,
			},
			GRAPH: {
				type: "federated_credential",
				provider: "azure",
				tenant_id: "cc96b2d2-d808-4ff0-a6c0-cdeecde33a9c",
				client_id: "0f5b2c1d-3e4a-4b6c-8d7e-9f0a1b2c3d4e",
				audience: undefined,
				remote: true,
			},
		});
	});

	test("maps send-email bindings", ({ expect }) => {
		expect(
			getRemoteBindings({
				env: {
					DESTINATION: {
						type: "send-email",
						destinationAddress: "destination@example.com",
						allowedSenderAddresses: ["sender@example.com"],
						dev: { remote: true },
					},
					ALLOWED_DESTINATIONS: {
						type: "send-email",
						allowedDestinationAddresses: [
							"first@example.com",
							"second@example.com",
						],
					},
					UNRESTRICTED: { type: "send-email" },
				},
			})
		).toEqual({
			DESTINATION: {
				type: "send_email",
				destination_address: "destination@example.com",
				allowed_sender_addresses: ["sender@example.com"],
				remote: true,
			},
			ALLOWED_DESTINATIONS: {
				type: "send_email",
				allowed_destination_addresses: [
					"first@example.com",
					"second@example.com",
				],
				allowed_sender_addresses: undefined,
				remote: undefined,
			},
			UNRESTRICTED: {
				type: "send_email",
				allowed_sender_addresses: undefined,
				remote: undefined,
			},
		});
	});
});
