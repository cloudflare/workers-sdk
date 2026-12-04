---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Read secrets and settings from the dispatch namespace when deploying with `--dispatch-namespace`

`wrangler deploy --dispatch-namespace` read the Worker's secrets and settings from the account-level endpoints instead of the dispatch namespace endpoints. With a namespace-scoped API token, the secrets request returned 403 and blocked deploys of Workers with vars or bindings. The settings request also returned 403, so existing bindings were not inherited.
