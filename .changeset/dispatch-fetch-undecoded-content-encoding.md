---
"miniflare": patch
---

Fix `dispatchFetch()` responses whose `Content-Encoding` and `Content-Length` didn't match their body

`Miniflare#dispatchFetch()` decodes compressed response bodies and moves their `Content-Encoding` header to `MF-Content-Encoding`. Previously it did this for every response, so a body in an encoding it can't decode, such as `compress` or a dictionary-compressed `dcz`, came back still compressed with no `Content-Encoding`, and a `HEAD` or `304` response lost its `Content-Encoding` although it has no body to decode. It also kept the `Content-Length` of the compressed bytes on a body it had decoded. Now only a decoded body has its `Content-Encoding` moved to `MF-Content-Encoding` and its `Content-Length` removed; other responses keep their headers, so callers like the Vite plugin pass them on intact. WebSocket upgrades are unchanged.
