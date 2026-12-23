---
"@cloudflare/vitest-plugin": patch
---

Look up RPC methods and properties of Worker entrypoints and Durable Objects like production does

Calls like `exports.MyEntrypoint.runs.list()` or `stub.counter.increment()`, where `runs` or `counter` is a getter that returns an `RpcTarget`, failed in tests with `The RPC receiver does not implement the method "list"`. They now work, and so do getters that return a stub, a service binding or a property of one.

Tests now also fail where production does:

- when a getter of an entrypoint, a Durable Object or an `RpcTarget` returns `undefined` (return `null` instead)
- when an instance property shadows a method of a `WorkerEntrypoint`
- when a method that uses `this` is read first and called later, as in `const method = await stub.method; await method()`
- when a getter that returns a promise of a function is called directly, as in `await stub.getter()`

The error for a missing member now matches production too: `The RPC receiver does not implement the method "x"` instead of `The RPC receiver does not implement "x"`. You may need to update snapshots that contain it.
