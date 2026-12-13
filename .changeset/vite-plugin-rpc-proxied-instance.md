---
"@cloudflare/vite-plugin": patch
---

Fix RPC in `vite dev` to Worker entrypoints and Durable Objects whose constructor returns a `Proxy`

When a `WorkerEntrypoint` or `DurableObject` class was wrapped so that its constructor returns a `Proxy`, as instrumentation libraries such as Sentry's `withSentry` do, RPC methods were read from the class prototype, bypassing the `Proxy`. Methods that use `#private` members then failed with `TypeError: Receiver must be an instance of class …`. RPC properties are now read through the instance, as in production.

Also as in production, a method that an instance property shadows can no longer be called over RPC in `vite dev`. For example, a method rebound in the constructor with `this.method = this.method.bind(this)` now fails with an error that explains how to fix it, rather than working in development and failing once deployed.
