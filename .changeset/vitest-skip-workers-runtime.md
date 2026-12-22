---
"@cloudflare/vite-plugin": patch
---

Fix Vitest failing to start in projects that use the Vite plugin

The plugin configured Vitest's own server as a Worker development server. Vitest 5 then failed with `ReferenceError: module is not defined` when the Worker imported a CommonJS package, and hung in browser mode. Vitest 4 on Node.js 24 failed because the plugin rejected the options that Vitest sets. The plugin now does nothing on Vitest's server, except to stop it from serving files such as `.dev.vars`. Development servers created inside a test still run the Worker.
