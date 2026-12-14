---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
"@cloudflare/config": minor
"@cloudflare/test-server": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
"@cloudflare/workers-utils": minor
"miniflare": minor
"wrangler": minor
---

Support `remote: true` on `oidc_tokens` bindings in local development

There's no local OIDC token signer, so an `oidc_tokens` binding wasn't available in `wrangler dev`, and `remote: true` was a configuration error. With `remote: true`, `getToken()` now goes to a remote dev session of the deployed Worker, which signs real tokens:

```jsonc
"oidc_tokens": [{ "binding": "AWS_TOKEN", "audience": "sts.amazonaws.com", "remote": true }]
```

or in `cloudflare.config.ts`, where the Vite and Vitest plugins use it too:

```ts
env: {
	AWS_TOKEN: bindings.oidcToken({
		audience: "sts.amazonaws.com",
		dev: { remote: true },
	}),
}
```

Migrating a Wrangler configuration to `cloudflare.config.ts` keeps the setting.

The tokens' subject is `worker:<script tag>:dev`, never the deployed Worker's `worker:<script tag>`. A trust policy that matches `worker:<script tag>` exactly refuses them, so add the dev subject to a role you use for development. The Worker must already be deployed: the session names it by its script tag.
