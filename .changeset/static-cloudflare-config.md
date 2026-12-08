---
"@cloudflare/config": minor
"@cloudflare/autoconfig": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
"create-cloudflare": minor
"wrangler": minor
---

Support `cloudflare.config.json` as a static Cloudflare project config.

JSON files use the same resolved configuration as `cloudflare.config.ts` and support an optional `$schema` for editor completion. The Vite plugin, the Workers Vitest integration, and experimental Wrangler configuration accept either filename. Automatic discovery reports a conflict when both files exist in the same directory.
