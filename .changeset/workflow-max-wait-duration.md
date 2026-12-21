---
"@cloudflare/workflows-shared": patch
"miniflare": patch
"wrangler": patch
---

Limit Workflow sleeps and `waitForEvent` timeouts to 5 years

`step.sleep()`, `step.sleepUntil()` and `step.waitForEvent()` now fail the instance when they would wait more than 5 years. The error says `Sleep duration for "<name>" exceeds the maximum of 5 years` or `Wait for Event timeout duration for "<name>" exceeds the maximum of 5 years`.
