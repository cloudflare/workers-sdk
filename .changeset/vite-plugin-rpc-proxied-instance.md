---
"@cloudflare/vite-plugin": patch
---

Fix RPC in `vite dev` to Worker entrypoints and Durable Objects whose constructor returns a `Proxy`

When a `WorkerEntrypoint` or `DurableObject` class was wrapped so that its constructor returns a `Proxy`, as instrumentation libraries such as Sentry's `withSentry` do, RPC methods were read from the class prototype, bypassing the `Proxy`. Methods that use `#private` members then failed with `TypeError: Receiver must be an instance of class …`. RPC properties are now read through the instance, as in production. As in production, a prototype member that an instance property shadows can no longer be called over RPC.
