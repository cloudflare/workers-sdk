---
"@cloudflare/test-server": minor
---

Add a `containers` option to run tests without Docker

Builds with Containers needed Docker to run in a test server. Turn off all local Containers with:

```ts
createTestServer({ containers: false, workers });
```

Durable Objects that use a Container, including those of test-only Workers, still run, but `ctx.container` is `undefined`.
