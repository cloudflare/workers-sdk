---
"@cloudflare/workflows-shared": patch
"miniflare": patch
"wrangler": patch
---

Reject `step.do()` when a Workflow step's output can't be stored, before the local instance stops

When a step returned a value that can't be serialised, an invalid `ReadableStream`, or output over the storage limit, the local Workflows engine marked the instance as errored and stopped it while `step.do()` was still pending. `run()` was cancelled at its `await`, so its `catch` and `finally` blocks never ran.

Now `step.do()` rejects with the error the instance records, and the local engine stops once `run()` settles, or 5 seconds later if `run()` hasn't settled by then. Until it stops, other steps don't run or log further results: pending and later `step.do()`, `step.sleep()` and `step.waitForEvent()` calls reject with the same error, and the instance stays errored. A step still writing a `ReadableStream` it returned ends only when the engine stops.
