---
"@cloudflare/vite-plugin": patch
---

Forward request headers as sent in the Vite plugin

Previously, `vite dev` and `vite preview` could add default `Accept`, `Accept-Language`, `Sec-Fetch-Mode` and `User-Agent` headers or add `Cache-Control: no-cache` and `Pragma: no-cache` to conditional requests. Workers now receive these headers as the client sent them, including any explicit `Sec-Fetch-Mode` value.
