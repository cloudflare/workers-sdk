---
"miniflare": patch
---

Support promise pipelining and callbacks in Workers RPC calls from `getPlatformProxy()` and `getBindings()`

When calling a service binding or Durable Object stub from Node.js, `await` the result of each RPC call or property read, even if it previously returned a plain value. This also applies to bindings implemented as services (such as Secrets Store and Flagship) and to returned `RpcTarget`s and functions. You can now chain calls with a single `await`, as in `await env.SVC.getCounter().increment()`, or pass a Node.js function as a callback without blocking the main thread while the Worker runs.

The new transport cannot send `Map`, `Set`, `RegExp`, `File` or cyclic values. It drops object keys such as `constructor` and reserves method names including `dup`, `map`, `onRpcBroken` and `toJSON`. For large payloads, use a `ReadableStream` instead of inline arguments, which Miniflare rejects if their estimated size exceeds 31 MiB.
