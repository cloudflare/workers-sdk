---
"@cloudflare/vite-plugin": patch
---

Fix requests failing with "Parent environment not initialized" while the dev server restarts

Requests sent straight to your Worker during a dev server restart, such as with `assets.runWorkerFirst`, could reach the new Workers runtime before it was ready and get a 500. WebSocket upgrades and `/cdn-cgi/local/` requests were affected too. They now wait until the runtime is ready.
