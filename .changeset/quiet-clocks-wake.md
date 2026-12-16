---
"@cloudflare/workflows-shared": patch
"miniflare": patch
---

Resume local Workflow sleeps, retries and timeouts after the runtime restarts

Previously, a Workflow instance that was sleeping when Miniflare reloaded (for example through `setOptions()`) stayed `running` forever, because the timer waiting on the sleep was lost. The engine now sets a Durable Object alarm for its earliest pending timer and resumes the instance when it fires.
