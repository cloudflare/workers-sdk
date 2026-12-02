---
"miniflare": patch
---

Fix synchronous proxy calls failing with `fetch failed` / `read ECONNRESET` after the Workers runtime was briefly stalled

Synchronous proxy calls, such as `D1Database#prepare()` through `getPlatformProxy()` or `Miniflare#getD1Database()`, reused idle keep-alive connections to the runtime. If the runtime closed such a connection without reading a request already written into it, as it can after being descheduled on a busy machine, the call failed. Synchronous proxy calls no longer reuse connections.
