---
"@cloudflare/vite-plugin": patch
---

Show a clear error for `vite build --watch`

In projects with a Worker, these builds stopped with `Expected entry chunk with name "index"`. In assets-only projects, they crashed or missed changes to the Cloudflare config. Watch builds now fail before anything is built, and the error suggests `vite dev` or rerunning `vite build`.
