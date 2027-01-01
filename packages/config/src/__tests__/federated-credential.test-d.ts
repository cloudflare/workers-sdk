import { bindings, defineWorker } from "../public";
import type { InferEnv } from "../public";

const config = defineWorker({
	name: "orders",
	compatibilityDate: "2026-12-01",
	env: {
		ORDERS_AWS: bindings.federatedCredential({
			provider: "aws",
			roleArn: "arn:aws:iam::123456789012:role/orders-worker",
			region: "eu-west-1",
		}),
		VERTEX: bindings.federatedCredential({
			provider: "gcp",
			workloadIdentityProvider:
				"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
		}),
		ORDERS_RUN: bindings.federatedCredential({
			provider: "gcp",
			workloadIdentityProvider:
				"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
			serviceAccount: "orders@my-project.iam.gserviceaccount.com",
			targetUrl: "https://orders-123.us-central1.run.app",
		}),
		CLAUDE: bindings.federatedCredential({
			provider: "anthropic",
			organizationId: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
			federationRuleId: "fdrl_01AbCdEfGh",
			dev: { remote: true },
		}),
		OPENAI: {
			type: "federated-credential",
			provider: "openai",
			identityProviderId: "idp_abc123",
			serviceAccountId: "svcacct_abc123",
		},
		GRAPH: bindings.federatedCredential({
			provider: "azure",
			tenantId: "cc96b2d2-d808-4ff0-a6c0-cdeecde33a9c",
			clientId: "0f5b2c1d-3e4a-4b6c-8d7e-9f0a1b2c3d4e",
		}),
	},
});

declare const env: InferEnv<typeof config>;
const aws: AwsCredentialBinding = env.ORDERS_AWS;
const gcp: GcpCredentialBinding = env.VERTEX;
const cloudRun: GcpCredentialBinding = env.ORDERS_RUN;
const anthropic: AnthropicCredentialBinding = env.CLAUDE;
const openai: OpenAiCredentialBinding = env.OPENAI;
const azure: AzureCredentialBinding = env.GRAPH;
void aws.handle;
void [gcp, cloudRun, anthropic, openai, azure];
// @ts-expect-error A GCP binding has no AWS SDK handler.
void env.VERTEX.handle;

bindings.federatedCredential({
	provider: "aws",
	roleArn: "arn:aws:iam::123456789012:role/orders-worker",
	region: "eu-west-1",
	// @ts-expect-error Another provider's field.
	serviceAccount: "vertex@my-project.iam.gserviceaccount.com",
});

bindings.federatedCredential({
	// @ts-expect-error An unknown provider.
	provider: "github",
	roleArn: "arn:aws:iam::123456789012:role/orders-worker",
});

// @ts-expect-error An Azure binding needs a client ID.
bindings.federatedCredential({
	provider: "azure",
	tenantId: "cc96b2d2-d808-4ff0-a6c0-cdeecde33a9c",
});

// @ts-expect-error An AWS binding needs a region.
bindings.federatedCredential({
	provider: "aws",
	roleArn: "arn:aws:iam::123456789012:role/orders-worker",
});

// @ts-expect-error Domain-wide delegation needs a service account and scopes.
bindings.federatedCredential({
	provider: "gcp",
	workloadIdentityProvider:
		"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
	subject: "admin@example.com",
});

// @ts-expect-error A Cloud Run binding sends an ID token, which has no scopes.
bindings.federatedCredential({
	provider: "gcp",
	workloadIdentityProvider:
		"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
	serviceAccount: "orders@my-project.iam.gserviceaccount.com",
	scopes: ["https://www.googleapis.com/auth/cloud-platform"],
	targetUrl: "https://orders-123.us-central1.run.app",
});

// @ts-expect-error A Cloud Run binding needs a service account.
bindings.federatedCredential({
	provider: "gcp",
	workloadIdentityProvider:
		"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
	targetUrl: "https://orders-123.us-central1.run.app",
});

defineWorker({
	name: "orders",
	compatibilityDate: "2026-12-01",
	env: {
		ORDERS_AWS: {
			type: "federated-credential",
			provider: "aws",
			roleArn: "arn:aws:iam::123456789012:role/orders-worker",
			region: "eu-west-1",
			// @ts-expect-error Another provider's field in a plain object.
			identityProviderId: "idp_abc123",
		},
	},
});
