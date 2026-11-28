---
"@cloudflare/test-server": minor
---

Add a `containers` option to turn off local Containers

Set `createTestServer({ containers: false, workers })` to run a build without Docker. Durable Objects that use a Container then run without one, so `ctx.container` is `undefined`.
