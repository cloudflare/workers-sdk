---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Treat reordered `routes` as unchanged when comparing local and deployed Worker config

Deploying unchanged configuration whose `routes` were listed in a different order from the deployed Worker, for example a Worker with both a route and a Custom Domain, no longer reports those routes as removed and re-added or marks the change as destructive. Actual route additions, removals and changes are still reported.
