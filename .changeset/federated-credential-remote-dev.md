---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/test-server": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
"@cloudflare/workers-utils": minor
"miniflare": minor
"wrangler": minor
---

Support `remote: true` on `federated_credentials` bindings in local development

A `federated_credentials` binding exchanges the Worker's OIDC token, and there's no local signer, so the binding wasn't available in `wrangler dev`, and `remote: true` was a configuration error. With `remote: true`, the binding's requests now go to a remote dev session of the deployed Worker, which gets real credentials from the provider:

```jsonc
"federated_credentials": [
	{
		"binding": "ORDERS_AWS",
		"provider": "aws",
		"role_arn": "arn:aws:iam::123456789012:role/orders-worker-dev",
		"region": "eu-west-1",
		"remote": true
	}
]
```

or in `cloudflare.config.ts`, where the Vite and Vitest plugins use it too:

```ts
env: {
	ORDERS_AWS: bindings.federatedCredential({
		provider: "aws",
		roleArn: "arn:aws:iam::123456789012:role/orders-worker-dev",
		region: "eu-west-1",
		dev: { remote: true },
	}),
}
```

Migrating a Wrangler configuration to `cloudflare.config.ts` keeps the setting, and `remote` isn't uploaded on deploy.

The token that the binding exchanges has the subject `worker:<script tag>:dev`, never the deployed Worker's `worker:<script tag>`. A trust policy that matches `worker:<script tag>` exactly refuses it, so use a role, service account or federation rule that trusts the dev subject. The Worker must already be deployed: the session names it by its script tag.
