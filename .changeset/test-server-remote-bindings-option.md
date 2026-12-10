---
"@cloudflare/test-server": minor
---

Add a `remoteBindings` option to `createTestServer()` to disable remote bindings

```ts
const server = createTestServer({
	workers: [{ projectDir: "./" }],
	remoteBindings: false,
});
```

This lets you test application logic without Cloudflare credentials. Bindings that run locally, such as KV, D1 and R2, use local storage instead of their remote resources, and calls to bindings that only run remotely, such as AI and Vectorize, throw an error.
