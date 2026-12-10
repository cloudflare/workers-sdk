---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/autoconfig": minor
---

Add the `federated_credentials` binding

A federated credential binding exchanges the Worker's OIDC identity for short-lived credentials with a cloud or AI provider, and signs or authenticates the Worker's requests to that provider. No long-lived keys are stored as secrets. Each binding names a `provider` (`aws`, `gcp`, `anthropic` or `openai`) and that provider's fields. In `cloudflare.config.ts`, with `bindings` from `cf/config`:

```ts
env: {
	ORDERS_AWS: bindings.federatedCredential({
		provider: "aws",
		roleArn: "arn:aws:iam::123456789012:role/orders-worker",
		region: "eu-west-1",
	}),
},
```

Or in a Wrangler config:

```jsonc
"federated_credentials": [
	{
		"binding": "ORDERS_AWS",
		"provider": "aws",
		"role_arn": "arn:aws:iam::123456789012:role/orders-worker",
		"region": "eu-west-1"
	}
]
```

`env.ORDERS_AWS.fetch(request)` sends the request with credentials for the role. Wrangler validates each provider's fields, uploads the binding, generates its type (`AwsCredentialBinding`, `GcpCredentialBinding`, `AnthropicCredentialBinding` or `OpenAiCredentialBinding`), and prints it in the bindings table. `audience` is optional and defaults to the provider's standard audience. A `gcp` entry with `target_url` and `service_account` calls that private Cloud Run service with the service account's ID token instead, and sends only to it. In `cloudflare.config.ts`, the binding's runtime type follows `provider`, and the `wrangler-to-cf` codemod converts `federated_credentials` entries. The binding isn't available in local or remote development yet. Accounts must be enabled for the binding before they can deploy it.
