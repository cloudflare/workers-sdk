---
"@cloudflare/vite-plugin": patch
---

Show a clear error for `vite build --watch` in projects with a Worker

These builds stopped with `Expected entry chunk with name "index"`. The error now says that watch mode isn't supported and suggests `vite dev` or rerunning `vite build`.
