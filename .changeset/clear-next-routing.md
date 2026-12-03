---
"@cloudflare/autoconfig": minor
---

Remove the experimental `cf:build` script override

Autoconfig no longer selects `cf:build` for Next.js projects. OpenNext applications that want to use `cf` should migrate to vinext. Wrangler's OpenNext support and the existing Next.js static export path are unchanged.
