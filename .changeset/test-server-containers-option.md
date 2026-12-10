---
"@cloudflare/test-server": minor
---

Add a `containers` option to run tests without Docker

Builds with Container-backed Durable Objects needed Docker to run in a test server. Turn local Containers off with:

```ts
createTestServer({ containers: false, workers });
```

Those Durable Objects, including those of test-only Workers, still run, but without their Containers, so `ctx.container` is `undefined`.
