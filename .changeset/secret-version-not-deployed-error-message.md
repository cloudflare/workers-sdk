---
"wrangler": patch
---

Fix misleading error message when modifying secrets on a Worker whose latest version is not deployed

When `wrangler secret put` or `wrangler secret bulk` failed because the latest uploaded Worker version was not currently deployed (API errors 10214/10215), Wrangler previously directed users to modify secrets in the Cloudflare dashboard, while `wrangler secret delete` surfaced the raw API error. All three commands now direct users to use the corresponding `wrangler versions secret` command (`put`, `bulk`, or `delete`) followed by `wrangler versions deploy --name <worker-name>`.
