---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Deploy Workflows with API tokens that can't read the account's workers.dev subdomain

A Worker that has Workflows and doesn't publish to workers.dev made `wrangler deploy` look up the account's workers.dev subdomain before deploying its Workflows. A token scoped to individual Workers can't read it, so the deploy failed with "Authentication error [code: 10000]" after uploading the Worker and before deploying its Workflows. Wrangler now carries on with the deploy when the token can't read the subdomain, as it already does for workers.dev URLs. The Workflows API creates the subdomain itself when the account doesn't have one.
