---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
---

Add a `typ` option to `oidc_tokens` bindings for Workload Authorization Grants

An OIDC token binding can now issue a Workload Authorization Grant instead of an OIDC token. A grant is the same token with `oauth-wag+jwt` in its `typ` header. An OAuth authorization server that trusts the account's issuer accepts it in place of a stored client credential, so a Worker can sign in to that server, such as an MCP server's, without holding a secret. The audience of a grant is the authorization server's issuer: an `https` URL with no query, fragment or userinfo. In `cloudflare.config.ts`, with `bindings` from `cf/config`:

```ts
env: {
	AS_GRANT: bindings.oidcToken({
		audience: "https://auth.example.com",
		typ: "oauth-wag+jwt",
	}),
},
```

Or in a Wrangler config:

```jsonc
"oidc_tokens": [
	{
		"binding": "AS_GRANT",
		"audience": "https://auth.example.com",
		"typ": "oauth-wag+jwt"
	}
]
```

`await env.AS_GRANT.getToken()` then returns a grant. `typ` defaults to `JWT`, so existing bindings keep issuing OIDC tokens. Wrangler validates the value, uploads it with the binding and shows it in the bindings table, and the deploy output says when a Worker's bindings issue grants. The `wrangler-to-cf` codemod converts it. A grant is issued only to a deployed Worker: `getToken()` fails in a Preview.
