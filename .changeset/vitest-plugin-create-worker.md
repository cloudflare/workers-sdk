---
"@cloudflare/vitest-plugin": minor
---

Add an experimental `createWorker()` helper to `cloudflare:test`

`createWorker()` loads the Worker under test into its own isolate with the Worker Loader API, with the `env`, `props` and outbound handler the test chooses, and calls it the way the platform does:

```ts
await using worker = await createWorker({ env: { GREETING: "Bonjour" } });
const response = await worker.fetch("/greet?name=Ada");
```

This is a prototype for discussion.
