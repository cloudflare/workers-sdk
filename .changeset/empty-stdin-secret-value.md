---
"wrangler": patch
---

Error instead of uploading an empty secret when a secret value read from stdin is empty

`wrangler secret put`, `wrangler versions secret put`, `wrangler pages secret put`, `wrangler preview secret put` and `wrangler preview base-config secret put` previously uploaded an empty secret value and reported success when nothing, or only whitespace, was piped into stdin. They now fail with an error explaining that no secret value was provided on stdin, so an empty secret value read from stdin is no longer uploaded; use the matching `secret delete` command to remove a secret instead. Secret values entered at the interactive prompt are unchanged.
