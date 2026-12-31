---
"@cloudflare/vite-plugin": patch
---

Support nested properties in RPC calls in `vite dev`

RPC calls such as `await stub.api.greet()` failed with `The RPC receiver does not implement the method "greet"` when `stub` was a Durable Object stub or a service binding to a `WorkerEntrypoint`. The plugin now looks up the whole path once the class has loaded.

This also fixes a `DataCloneError` when awaiting a getter that returns an `RpcStub`.
