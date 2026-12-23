---
"@cloudflare/vite-plugin": patch
---

Limit Workflow sleeps and `waitForEvent` timeouts to 5 years

`step.sleep()`, `step.sleepUntil()` and `step.waitForEvent()` now fail the Workflow instance when they would wait more than 5 years, as they do in production.
