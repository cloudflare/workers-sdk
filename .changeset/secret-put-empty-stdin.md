---
"wrangler": patch
---

Refuse to upload an empty secret read from stdin

When stdin is not a terminal, `wrangler secret put` reads the secret value from stdin. If nothing was piped in, such as when the command ran from a script or CI step, or the command piping the value printed nothing, Wrangler previously uploaded an empty secret and reported success, leaving the Worker to fail later at runtime. Wrangler now errors instead, and uploads nothing, when stdin provides no value or only whitespace.

This applies to `wrangler secret put`, `wrangler versions secret put`, `wrangler pages secret put`, `wrangler preview secret put` and `wrangler preview base-config secret put`. Scripts that pipe an empty value into these commands on purpose will now fail. To set a secret to an empty string deliberately, enter it at the interactive prompt, or use the matching `secret bulk` command, for example `echo '{"MY_SECRET": ""}' | wrangler secret bulk`.
