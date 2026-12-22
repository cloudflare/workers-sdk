---
"wrangler": patch
---

Reduce Wrangler's runtime dependencies by removing the Cloudflare TypeScript SDK.

Installing Wrangler no longer pulls in the `cloudflare` package and its dependencies, such as the deprecated `node-domexception`.
