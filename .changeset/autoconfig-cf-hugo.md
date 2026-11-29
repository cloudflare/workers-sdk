---
"@cloudflare/autoconfig": minor
---

Build Hugo sites on cf

cf now recognises Hugo sites, runs `hugo`, and deploys the `public` folder it builds. Before, cf deployed whatever was already in `public` without building the site. The deploy script spells out both steps, `hugo && cf deploy public`, so you can see and change them.
