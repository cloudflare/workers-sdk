---
"miniflare": minor
"@cloudflare/vite-plugin": patch
---

Warn when `.dev.vars` contains keys that aren't declared with `bindings.secret()`

With `cloudflare.config.ts`, only declared secrets read their local values from `.dev.vars`, unlike Wrangler, which adds every key to `env`. Previously, an undeclared key was silently `undefined` on `env` in `vite dev` (and so `cf dev`). The Vite plugin now warns at startup, listing these keys and explaining how to declare them.
