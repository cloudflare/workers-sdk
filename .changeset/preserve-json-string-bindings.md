---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/config": patch
"@cloudflare/deploy-helpers": patch
"@cloudflare/autoconfig": patch
"@cloudflare/vitest-plugin": patch
---

Preserve string-valued JSON bindings when importing a deployed Worker.

`wrangler init --from-dash` writes these bindings to `json_vars` so they remain JSON bindings on the next deploy. Plain-text strings and non-string JSON values in `vars` are unchanged.
