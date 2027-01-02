---
"@cloudflare/workers-shared": minor
---

Add a `pages` option to the asset Worker that serves a deployment like Pages

`pages` takes the metadata of a Pages deployment. When it is set, the asset Worker finds assets, redirects HTML paths and handles missing pages the way Pages does, and uses the redirects and headers in that metadata. Workers without the option are not affected.
