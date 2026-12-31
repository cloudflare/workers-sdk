---
"wrangler": patch
---

Point to the R2 dashboard when R2 is not enabled on the account

When a request fails with API error code `10042` because R2 has not been enabled on the account yet, Wrangler now links to the R2 section of the Cloudflare dashboard so it can be enabled, instead of suggesting that the user open a bug report on `workers-sdk`.
