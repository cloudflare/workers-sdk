---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/autoconfig": patch
---

Add an object form of `workers_dev` to turn on the workers.dev email address of a Worker (beta)

`workers_dev` now also accepts an object that sets the workers.dev URL (`http`) and the workers.dev email address (`email`) separately. An omitted part keeps its default, so `http` follows the usual `workers_dev` default. A Worker that exports an `email()` handler and has `email` turned on receives mail at `<worker-name>@<your-subdomain>.workers.dev`. This is a beta feature, and it must be available for your account.

```jsonc
{
	"workers_dev": { "http": true, "email": true },
}
```

`wrangler deploy` sends the `email` part with the workers.dev subdomain update, and prints the address next to the workers.dev URL when it receives mail. When `email` is on but the address does not receive mail, for example because a deployed version does not export `email()`, Wrangler prints the address with `(off)` and the reason that the API gives. The address needs the workers.dev URL: `{ "http": false, "email": true }` is a configuration error, and when the URL is off by default (because the Worker has routes), Wrangler warns that the address will not receive mail and deploys the rest. The configuration decides: when `email` is not set, including with `workers_dev: true` or `false`, Wrangler resets it to the default (off during the beta). This also clears a value that was set in the dashboard. When the Worker was last deployed from the dashboard, the usual remote configuration diff shows that value before the deploy overrides it, and accepting the remote values writes it back to your configuration as `workers_dev: { "http": ..., "email": ... }`. `wrangler init --from-dash` also writes the email part when the Worker has one stored. If the account can't use the address, Wrangler warns and deploys the rest of the configuration.
