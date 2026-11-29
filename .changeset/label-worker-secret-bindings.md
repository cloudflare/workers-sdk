---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Label Worker secrets as `Secret` in the bindings table

Bindings supplied with `--secrets-file` were labeled `Environment Variable`, even though they were uploaded as secrets. Their values remain hidden, and ordinary environment variables keep their existing label.
