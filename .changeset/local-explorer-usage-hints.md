---
"wrangler": patch
"@cloudflare/vite-plugin": patch
"create-cloudflare": patch
---

List the Local Explorer's `usage` table in the hints for coding agents

The Local Explorer routes printed for coding agents, and the `AGENTS.md` that create-cloudflare writes, now list the `usage` table next to `spans` and `logs`, so agents can check the requests, binding calls, rows and keys their Workers used.
