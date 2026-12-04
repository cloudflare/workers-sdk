---
"@cloudflare/autoconfig": patch
"@cloudflare/containers-shared": patch
"@cloudflare/deploy-helpers": patch
"@cloudflare/workers-auth": patch
"@cloudflare/workers-utils": patch
---

Fix TypeScript declaration resolution for package exports

Conditional exports are order-sensitive. Putting `types` first lets TypeScript select the declaration entry before another condition matches. The `@cloudflare/workers-utils` root export keeps separate declarations for browser and Node consumers without changing either runtime entry point.
