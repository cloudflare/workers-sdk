---
"wrangler": patch
---

Fix misleading error message when modifying secrets on a Worker whose latest version is not deployed

When `wrangler secret put`, `wrangler secret bulk`, or `wrangler secret delete` fails because the latest uploaded Worker version is not currently deployed (API errors 10214/10215), Wrangler previously directed users to modify secrets in the Cloudflare dashboard. The error message now directs users to use the corresponding `wrangler versions secret` command (`put`, `bulk`, or `delete`) followed by `wrangler versions deploy`, and `wrangler secret delete` now surfaces the same guidance instead of the raw API error.
