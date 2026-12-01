---
"@cloudflare/workers-utils": minor
---

Add a `wranglerConfigName` option to `getWorkerName`

`getWorkerName` now accepts the `name` from the project's Wrangler config and returns it as written, because it names an existing Worker. `WRANGLER_CI_OVERRIDE_NAME` still takes precedence, and the project and folder names it falls back to are still made valid.
