---
"@cloudflare/autoconfig": patch
---

Stop listing an existing `cloudflare.config.ts` as a file to create in the setup summary

On cf, the summary said it would create `cloudflare.config.ts` and showed generated defaults, even when the project already had one, such as one written by `cf migrate`. Setup keeps that file, so the summary no longer lists it.
