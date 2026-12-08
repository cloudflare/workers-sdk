---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Report the user's config filename in `verifyWorkerMatchesCITag` errors

`preUploadApiChecks` now passes `config.userConfigPath` to `verifyWorkerMatchesCITag`, so CI Worker name, account ID, and not-found errors reference the user's actual configuration file (such as `cloudflare.config.ts`, `wrangler.jsonc`, or a custom config filename) instead of falling back to `wrangler.json` from a generated build output config path.
