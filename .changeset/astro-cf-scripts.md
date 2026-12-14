---
"create-cloudflare": patch
---

Fix deployment and type generation scripts for Astro Workers projects that use the Cloudflare CLI

C3 now generates `cf deploy` and `cf workers types` scripts for Astro projects with `cloudflare.config.ts`. These projects no longer try to use Wrangler without a Wrangler configuration file. Astro projects that still use a Wrangler configuration keep their existing scripts.
