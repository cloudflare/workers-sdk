---
"wrangler": patch
---

Reduce Wrangler's runtime dependencies by removing the Cloudflare TypeScript SDK.

KV namespace commands, AI model schema lookups, and Cloudflare Tunnel commands now use Wrangler's shared API request helpers.
