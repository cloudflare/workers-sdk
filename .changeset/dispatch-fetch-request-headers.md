---
"miniflare": patch
"@cloudflare/vite-plugin": patch
---

Forward request headers as sent in Miniflare and the Vite plugin

Previously, `vite dev`, `vite preview` and `Miniflare#dispatchFetch()` could add default `Accept`, `Accept-Language`, `Sec-Fetch-Mode` and `User-Agent` headers or add `Cache-Control: no-cache` and `Pragma: no-cache` to conditional requests. Workers now receive these headers as the client sent them, including any explicit `Sec-Fetch-Mode` value.

`CoreHeaders.SEC_FETCH_MODE` is deprecated. Pass `Sec-Fetch-Mode` directly. Miniflare still strips the legacy `MF-Sec-Fetch-Mode` header before forwarding requests to the Worker.
