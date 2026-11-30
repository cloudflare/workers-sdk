---
"@cloudflare/autoconfig": minor
---

Deploy static Astro sites on cf without the Cloudflare adapter

On cf, an Astro site whose config sets `output: "static"` and no adapter is now built with `astro build` and deployed from `dist` as a static site, instead of having the Cloudflare adapter added. Such a site needs no Worker, and its Astro config is left unchanged.
