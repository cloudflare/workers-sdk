---
"wrangler": patch
---

Warn when a secret read from stdin is empty

When stdin is not a terminal, `wrangler secret put` reads the secret value from stdin. If nothing was piped in, such as when the command ran from a script or CI step, or the command piping the value printed nothing, Wrangler silently uploaded an empty secret and reported success, leaving the Worker to fail later at runtime. Wrangler now warns when stdin provides no value or only whitespace, so an accidental empty secret is easy to spot. The empty value is still uploaded, so scripts that set an empty secret on purpose keep working.

This applies to `wrangler secret put`, `wrangler versions secret put`, `wrangler pages secret put`, `wrangler preview secret put` and `wrangler preview base-config secret put`.
