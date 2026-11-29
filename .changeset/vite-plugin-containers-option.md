---
"@cloudflare/vite-plugin": minor
---

Add a `containers` option to turn off local Containers

Set `cloudflare({ containers: false })` to run `vite dev` and `vite preview` without Docker. Durable Objects that use a Container then run without one, so `ctx.container` is `undefined`. Builds, including pages they prerender, are unaffected.
