---
"@cloudflare/test-server": minor
---

Add experimental usage tracking

With `trackUsage: true`, the test server counts what every invocation does, such as Workers requests, KV calls or Durable Object SQLite rows written, using the `usage` table of Miniflare's local observability. `server.getUsage()` returns the counts per Worker and meter once usage has stopped arriving, and `server.clearUsage()` starts again from zero, so a test can assert how much a workload does.

In Vitest, add the `trackUsage()` plugin from `@cloudflare/test-server/vitest` to the config instead. Every test server in the project then tracks usage, each test counts from zero, its usage is recorded in its result's `meta.usage`, and after the run the usage of each test is printed and written to `.cloudflare/test-usage.json`.
