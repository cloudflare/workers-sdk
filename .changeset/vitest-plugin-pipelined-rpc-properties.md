---
"@cloudflare/vitest-plugin": patch
---

Support pipelined RPC calls through properties of Worker entrypoints and Durable Objects

Calls like `exports.MyEntrypoint.runs.list()` or `stub.counter.increment()`, where `runs` or `counter` is a getter that returns an `RpcTarget`, failed in tests with `The RPC receiver does not implement the method "list"`. They now behave as they do in production.
