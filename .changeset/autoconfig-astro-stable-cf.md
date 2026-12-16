---
"@cloudflare/autoconfig": patch
---

Set up Astro projects for cf with the stable `astro add cloudflare` instead of the Astro beta

Astro 7.5.1 is the first stable release whose `astro add` writes `cloudflare.config.ts`, so autoconfig first updates projects on an earlier Astro 7 release to Astro 7.5.1 or later.
