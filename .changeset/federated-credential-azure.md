---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
"miniflare": minor
---

Add the `azure` provider to `federated_credentials` bindings

An `azure` binding gets Microsoft Entra ID access tokens for an app registration or user-assigned managed identity that trusts the Worker through a federated credential, and sends the Worker's requests to Microsoft Graph and Azure APIs with them. It takes the directory (tenant) ID and the application (client) ID. In `cloudflare.config.ts`:

```ts
env: {
	GRAPH: bindings.federatedCredential({
		provider: "azure",
		tenantId: "<directory (tenant) ID>",
		clientId: "<application (client) ID>",
	}),
},
```

Or in a Wrangler config:

```jsonc
"federated_credentials": [
	{
		"binding": "GRAPH",
		"provider": "azure",
		"tenant_id": "<directory (tenant) ID>",
		"client_id": "<application (client) ID>"
	}
]
```

The binding's type is `AzureCredentialBinding`, and `audience` defaults to `api://AzureADTokenExchange`. After a deploy, Wrangler prints the federated credential to add to the app: the issuer, the audience and the Worker's exact subject.
