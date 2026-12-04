---
"@cloudflare/autoconfig": patch
---

Detect standard OpenNext projects before attempting cf setup

The OpenNext template uses `next build` in `package.json` and points Wrangler at `.open-next/worker.js`. Autoconfig now recognizes that combination when the OpenNext dependency is declared, so cf can direct users to migrate to Vinext before writing configuration files. Supported static exports and the Wrangler target are unchanged.
