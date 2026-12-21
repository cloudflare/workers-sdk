---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` restarting Miniflare at startup when the Worker exports a helper function

A function export now counts as a Durable Object only when it is a class, has methods on its prototype, or is declared as a Durable Object in the config.
