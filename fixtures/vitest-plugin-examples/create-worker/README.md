# 🧪 create-worker

A prototype of the two ways to test a Worker with `@cloudflare/vitest-plugin`:

- **Pure functions** are imported and called directly. They run in workerd, so Workers runtime APIs behave as in production.
- **Everything else goes through `createWorker()`**, which loads the Worker into its own isolate with the `env`, `props` and outbound handler the test chooses, then calls it the way the platform does.

| Test                                      | Overview                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| [greeting.test.ts](test/greeting.test.ts) | Pure functions, including one using the Web Crypto API                                     |
| [worker.test.ts](test/worker.test.ts)     | `createWorker()`: env overrides, outbound requests, MSW, `scheduled`, `queue`, entrypoints |
