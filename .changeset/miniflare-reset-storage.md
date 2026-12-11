---
"miniflare": minor
---

Add `Miniflare#unsafeResetStorage()` to delete all local storage without restarting `workerd`

It deletes KV, R2, D1 and Cache data, Durable Objects, Workflow instances, queued messages and stored emails in a few milliseconds, where disposing and recreating Miniflare takes hundreds. Running Durable Object and Workflow instances are aborted, and module-level state in Workers is kept.
