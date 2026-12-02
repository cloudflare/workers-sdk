---
"@cloudflare/pages-shared": minor
---

Serve the current deployment when a visitor navigates directly to an asset that was removed in a later deployment. Already-open pages can still load the previous deployment's scripts and data, including clients that don't send Fetch Metadata headers.
