---
"miniflare": patch
---

Keep unread `fetch()` response bodies readable after garbage collection

Miniflare's `fetch()` wraps the Response returned by `undici`, which cancels its unread body once the original Response is garbage collected, even while the wrapper is still in use. The wrapper now keeps the original alive for as long as it is reachable.
