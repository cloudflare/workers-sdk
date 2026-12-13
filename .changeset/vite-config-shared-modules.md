---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing to load a module that both `cloudflare.config.ts` and the Worker import

The dev server denies HTTP access to the modules `cloudflare.config.ts` imports, but Vite applied the same deny list when a Worker loaded its modules, so a Worker importing a module shared with the config failed with "Failed to load url". Workers can now import these modules, while the dev server still refuses to serve them over HTTP.
