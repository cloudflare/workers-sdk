---
"miniflare": patch
---

Keep the `Content-Encoding` header on compressed responses to rejected WebSocket upgrades

Miniflare doesn't decompress these responses, but `dispatchFetch()` still removed the header, so clients couldn't decode the body.
