---
"@cloudflare/vite-plugin": patch
---

Fix `vite build --watch` failing on the first build

A watch build now waits for the first Worker and client bundles before it writes the output config.
