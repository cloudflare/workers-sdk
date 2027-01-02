---
"@cloudflare/workers-shared": minor
---

Let requests turn off SPA mode in the asset Worker's `pages` mode

A Worker in front of a Pages project can send a header to get a 404 for a missing page instead of the project's `/index.html`. The asset Worker now honors it, as Pages does.
