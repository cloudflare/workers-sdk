---
"@cloudflare/workflows-shared": patch
"miniflare": patch
"wrangler": patch
---

Reject `step.do()` when a Workflow step's output can't be stored, before the instance stops

When a step returned a value that can't be serialised, an invalid `ReadableStream`, or output over the storage limit, the local Workflows engine marked the instance as errored and stopped it while `step.do()` was still pending. `run()` was cancelled at its `await`, so its `catch` and `finally` blocks never ran. Now `step.do()` rejects with the error the instance records, and the engine stops once `run()` settles, as deployed Workflows do. Any later `step.do()`, `step.sleep()` or `step.waitForEvent()` call rejects with the same error, and the instance stays errored.
