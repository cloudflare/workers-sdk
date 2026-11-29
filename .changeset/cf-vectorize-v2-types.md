---
"@cloudflare/config": minor
"@cloudflare/autoconfig": patch
---

Use `bindings.vectorizeV2()` in `cloudflare.config.ts` to infer the V2 `Vectorize` runtime type. Wrangler config migration now uses this helper for bindings with `index_version = "v2"`. Existing bindings keep their types.
