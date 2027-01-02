---
"@cloudflare/workers-shared": minor
---

Add `Link` headers for Early Hints in the asset Worker's `pages` mode

As Pages does, the asset Worker finds the resources a page preloads, and lists them in a `Link` header on later responses for that page in the same deployment.
