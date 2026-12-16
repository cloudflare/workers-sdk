---
"@cloudflare/autoconfig": patch
---

Warn when a migrated Vite project's deploy script still runs `wrangler deploy`

The migration keeps the script and suggests replacing its final `wrangler deploy` with `cf deploy --prebuilt`, so the build steps still run and the Vite build is deployed.
