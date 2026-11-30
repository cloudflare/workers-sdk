---
"@cloudflare/autoconfig": minor
---

Deploy Next.js static exports on cf as static sites

When a Next.js config sets `output: "export"`, cf now builds the site and deploys the folder Next.js exports to, `out` or the config's `distDir`, without a Worker. The deploy script spells out both steps, such as `next build && cf deploy out`. Other Next.js projects are set up as before.
