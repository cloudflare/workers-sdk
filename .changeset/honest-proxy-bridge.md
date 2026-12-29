---
"miniflare": patch
---

Keep Node.js responsive while Miniflare connects cold remote bindings for RPC calls and property reads

Use `await binding.property` to read RPC properties from Node.js when remote bindings are configured. Local-only Miniflare instances still support synchronous RPC getters, and chained calls can still be made before awaiting the result.

Miniflare also reports the remote connection error when a Hyperdrive binding cannot start its local database bridge.
