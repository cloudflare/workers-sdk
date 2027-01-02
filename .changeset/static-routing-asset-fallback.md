---
"@cloudflare/workers-shared": minor
---

Add a `fallback` option to the router Worker's `static_routing` config

With `fallback: "asset_worker"`, a request that matches none of the static routing rules always goes to the asset Worker. Without it, nothing changes: the router looks for a matching asset and then falls back to the user Worker. This lets the routing rules be the complete list of paths that can invoke the user Worker, which is how `_routes.json` works in Pages.
