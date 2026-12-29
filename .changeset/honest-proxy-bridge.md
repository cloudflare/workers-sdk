---
"miniflare": patch
---

Make proxied RPC methods return promises from the first call, avoiding a synchronous round trip. Report the remote connection error when a Hyperdrive binding cannot start its local database bridge.
