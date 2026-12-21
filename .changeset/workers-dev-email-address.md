---
"@cloudflare/config": minor
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": minor
"miniflare": patch
---

Add the workers.dev email address of a Worker to `workersDev` and `workers_dev` (beta)

`workersDev` in `cloudflare.config.ts` now also accepts an object that sets the workers.dev URL (`http`) and the workers.dev email address (`email`) separately. A Worker that exports an `email()` handler and has `email` turned on receives mail at `<worker-name>@<your-subdomain>.workers.dev`. This is a beta feature, and your account must be in the beta.

```ts
import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "my-worker",
		compatibilityDate: "2026-12-01",
		entrypoint,
		workersDev: { http: true, email: true },
	},
});
```

In Wrangler, `workers_dev` accepts the same object:

```jsonc
{
	"workers_dev": { "http": true, "email": true },
}
```

An omitted part keeps its default. The address needs the workers.dev URL, as in the dashboard, so `email: true` is an error when the URL is off, or when the URL is not set and the deployment has routes (fetch triggers or `domains` in `cloudflare.config.ts`). `wrangler deploy` prints the address next to the workers.dev URL. When the address does not receive mail, it prints `(off)` and, when Wrangler recognizes it, the reason. When the configuration does not set `email`, a deploy resets it to the default (off during the beta), and warns when this clears a value that was set in the dashboard. `wrangler init --from-dash` and the remote configuration diff also read the stored value. If your account can't use the address, Wrangler warns and deploys the rest of the configuration.
