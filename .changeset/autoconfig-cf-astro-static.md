---
"@cloudflare/autoconfig": minor
---

Deploy static Astro sites on cf without the Cloudflare adapter

On cf, an Astro site whose config sets `output: "static"` and no adapter is now built with `astro build` and deployed as a static site from `dist`, or the `outDir` its config sets, instead of having the Cloudflare adapter added. Such a site needs no Worker, and its Astro config is left unchanged. A config that cf can't read without running it, such as one built with `mergeConfig`, keeps the adapter setup.
