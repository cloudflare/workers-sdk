---
"@cloudflare/autoconfig": patch
"@cloudflare/containers-shared": patch
"@cloudflare/deploy-helpers": patch
"@cloudflare/workers-auth": patch
"@cloudflare/workers-utils": patch
---

Put the `types` condition first in package exports

Conditional exports are order-sensitive. Putting `types` first lets TypeScript select the declaration entry before another condition matches, without changing runtime entry points.
