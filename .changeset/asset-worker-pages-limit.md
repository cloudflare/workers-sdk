---
"@cloudflare/workers-shared": minor
---

Support `failOpen` in the asset Worker's `pages` mode

When the Functions of a Pages project are over their request limit, the project either serves assets in their place or returns an error page. The asset Worker now returns a 429 for projects that chose the error page.
