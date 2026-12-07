---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Label Worker secrets as `Secret` in the bindings table

Secrets were labeled `Environment Variable` in Wrangler's output. They are now labeled `Secret`. This applies to secrets uploaded with `--secrets-file`, values loaded from `.dev.vars` or `.env` during `wrangler dev`, and the output of `wrangler preview secret list` and `wrangler preview base-config secret list`. Values stay hidden, and variables passed with `--var` or `--vars` are still labeled `Environment Variable`.
