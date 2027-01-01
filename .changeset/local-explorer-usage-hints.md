---
"wrangler": patch
"@cloudflare/vite-plugin": patch
---

List the Local Explorer's `usage` table in the hints for coding agents

The Local Explorer routes printed by Wrangler and the Vite plugin now list the `usage` table next to `spans` and `logs`, so agents can check the requests, binding calls, rows and keys their Workers used.
