---
"@cloudflare/workflows-shared": patch
---

Include `rollback` in a local Workflow instance's `status()`

Under local development, `status()` now reports the outcome of the instance's rollback handlers, as `{ outcome: "complete", error: null }` or `{ outcome: "failed", error }`, matching a deployed Worker. Instances whose rollbacks never ran have no `rollback` field.
