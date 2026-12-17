---
"@cloudflare/vite-plugin": patch
---

Forward the Durable Object `[onHibernate]` lifecycle hook in Vite dev mode

Durable Object `[onHibernate]` hooks from `cloudflare:durable-objects` now run when the runtime evicts an idle instance during `vite dev`. The hook needs the `experimental` compatibility flag, because workerd only exposes `onHibernate` with it.
