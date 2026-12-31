# Miniflare API Proxy

Miniflare lets Node.js code use bindings that live in `workerd`. This directory
implements the client. It uses HTTP for native APIs and a WebSocket for Workers
RPC. Both connect to the same `ProxyServer` Durable Object in
[`src/workers/core/proxy.worker.ts`](../../../workers/core/proxy.worker.ts).

Using a Durable Object allows us to share references containing I/O objects like
streams across requests. The Durable Object contains a "heap", mapping addresses
to references. The "heap" is initialised with `globalThis` and `env`.

## Native APIs

Some native methods, such as D1's `prepare()`, must return synchronously.
The proxy client builds proxies for native objects on the heap. Accessing a
property on a proxy will result in a synchronous `GET` operation to the proxy
server. If the property is not a method, the value will be serialised back to
the client. Note this may involve putting more references on the "heap".

If the property is a method, the client will return a function from the access.
Future accesses to the same property key will return the same function without
the synchronous `GET` operation. Calling this function will serialise all the
arguments, then perform a synchronous `CALL` operation on the target, and the
return value will be serialised back to the client. If this function returns a
`Promise`, it will be stored on the "heap", and a reference returned. An
asynchronous `GET` operation will then be performed to resolve the `Promise`,
and serialise the result. If a function returns a `Promise` once, all future
calls will send asynchronous `CALL` operations instead, that resolve the
`Promise` without an additional round trip.

If the function call had `ReadableStream` arguments, the first will be sent
unbuffered after the rest of the arguments. All function calls with
`ReadableStream` or `Blob` arguments are assumed to be asynchronous. This
assumption is required as synchronous operations block the main thread and
prevent chunks from `ReadableStream`s being read.

## Workers RPC

For service bindings, Durable Object stubs and the `RpcTarget`s and functions
they return, the client wraps [Cap'n Web](https://github.com/cloudflare/capnweb)
stubs. RPC methods and properties return promises without blocking Node.js
while the Worker runs. This lets the Worker call functions passed from Node.js.
It also allows promise pipelining: `await env.SVC.getCounter().increment()`
sends both calls without waiting for the counter to come back first.

Native operations on these bindings still use HTTP. `fetch()` uses
`dispatchFetch()` to support WebSocket upgrades, `connect()` returns a socket
synchronously, and Durable Object stubs expose synchronous `id` and `name`.

Cap'n Web can't send `Map`, `Set`, `RegExp`, `File` or cyclic values. It drops
keys such as `constructor` and reserves method names such as `map()`. The proxy
also ignores `toJSON` so `JSON.stringify()` doesn't make a remote call.

`workerd` closes the WebSocket on messages over 32 MiB. The client rejects
calls whose estimated inline arguments exceed 31 MiB, counting bytes after
base64 encoding and blobs by size. It splits large byte chunks from streams
and HTTP bodies into 1 MiB chunks. A stream can appear only once per call,
including as a body. The client starts reading streams only after the call is
accepted, so a rejected call leaves them available for retry.

The estimate doesn't cover everything, notably callback results. If a message
closes the session, proxies for heap objects obtain fresh stubs on next use.
Each session owns a separate copy of any runtime RPC stub on the heap. Methods
saved from a proxy and stubs returned over the old session must be obtained again.

## Errors and lifetime

If the function call threw, or returned a `Promise` that rejected, the error
will be serialised and re-thrown/rejected in the client. Note that the stack
trace will be updated to reflect the calling location in the client, not the
server.

The client uses a `FinalizationRegistry` to release references it owns. When a
heap proxy is garbage collected, a `FREE` operation removes the corresponding
entry on the server. Cap'n Web releases awaited call results itself.

When `workerd` is restarted with `Miniflare#setOptions()` or stopped with
`Miniflare#dispose()`, the Cap'n Web session is closed and all proxies are
_poisoned_. Once a proxy is poisoned, it cannot be used and must be recreated.
Poisoned proxies are unregistered from the `FinalizationRegistry` too, as the
addresses they point to will be invalid
and shouldn't be freed again.
