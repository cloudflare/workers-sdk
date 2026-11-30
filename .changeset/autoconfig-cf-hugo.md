---
"@cloudflare/autoconfig": minor
---

Build Hugo sites on cf

cf now recognises Hugo sites, runs `hugo`, and deploys the folder it builds: `public`, or the `publishDir` that Hugo's TOML or JSON config sets. Before, cf deployed whatever was already in `public` without building the site. The deploy script spells out both steps, `hugo && cf deploy public`, so you can see and change them.
