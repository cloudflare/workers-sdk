---
"@cloudflare/vitest-plugin": minor
---

Add a `containers` pool option to turn off local Containers for `cloudflare.config.ts` projects

Set `cloudflareTest({ config: true, containers: false })` to run tests without Docker. Durable Objects that use a Container then run without one, so `ctx.container` is `undefined`. With a Wrangler configuration file, keep using `dev.enable_containers`.
