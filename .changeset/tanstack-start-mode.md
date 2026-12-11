---
"@cloudflare/autoconfig": patch
---

Accept `--mode` for TanStack Start projects

TanStack Start projects build and run with `vite build` and `vite dev`, which accept `--mode`. Autoconfig now reports that TanStack Start supports modes, so `cf build --mode <name>` and `cf dev --mode <name>` no longer fail for them.
