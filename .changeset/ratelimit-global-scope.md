---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/config": minor
"@cloudflare/autoconfig": minor
---

Add an optional `scope` field to rate limit bindings

Rate limit bindings now accept `scope: "global"`. By default each Cloudflare location counts requests on its own. A global binding counts requests across every location, so the limit applies to the namespace as a whole. Global scope is only available to accounts that have been given access; for other accounts, the deploy fails with an API error.

In a Cloudflare config (`cloudflare.config.ts`):

```ts
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		// ...
		env: {
			MY_RATE_LIMITER: bindings.rateLimit({
				namespace: "1001",
				simple: { limit: 100, period: 60 },
				scope: "global",
			}),
		},
	},
});
```

Or in a Wrangler config (`wrangler.jsonc`):

```jsonc
{
	"ratelimits": [
		{
			"name": "MY_RATE_LIMITER",
			"namespace_id": "1001",
			"simple": { "limit": 100, "period": 60 },
			"scope": "global",
		},
	],
}
```

`scope` must be `"global"` when set. Leaving it out keeps per-location counting and sends nothing to the API, so existing bindings deploy unchanged. Worker Previews deployments send the scope in the same way. Local development ignores the field and counts requests in one process.
