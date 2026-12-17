---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Ignore ordering differences when comparing deployed Worker routes and Custom Domains with local configuration. Reordering unchanged routes no longer triggers a destructive deploy warning.
