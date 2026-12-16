---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Fix Astro and Qwik setup in pnpm projects that have an `astro` or `qwik` script

Setup ran `pnpm astro add cloudflare`, and pnpm runs a `package.json` script with that name instead of the installed program. A project with a script such as `"astro": "astro dev"` therefore ran that script instead of adding the adapter. Setup now runs the installed `astro` and `qwik` programs directly.
