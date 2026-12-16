---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Fix missing routes in Waku 1.0 beta and RC projects set up by Wrangler

From `1.0.0-beta.0` on, Waku's file router expects page keys under `pages/` by default. Setup now writes `import.meta.glob('./pages/**/*.{tsx,ts}')` for those versions and keeps the `{ base: './pages' }` glob for older ones.
