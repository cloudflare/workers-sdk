---
"miniflare": patch
---

Keep Node.js responsive while Miniflare resolves RPC calls and properties, including when a cold remote binding needs Node.js to connect. Chained RPC calls still work before awaiting the result. Report the remote connection error when a Hyperdrive binding cannot start its local database bridge.
