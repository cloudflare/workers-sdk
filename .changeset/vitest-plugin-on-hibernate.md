---
"@cloudflare/vitest-plugin": patch
---

Forward Durable Object `[onHibernate]` lifecycle hooks in `@cloudflare/vitest-plugin`

Durable Object `[onHibernate]` hooks from `cloudflare:durable-objects` now run when `evictDurableObject()` or `evictAllDurableObjects()` evicts an object in Vitest tests.
