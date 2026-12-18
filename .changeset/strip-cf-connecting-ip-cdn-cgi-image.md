---
"miniflare": patch
---

Stop forwarding `CF-Connecting-IP` when fetching external `/cdn-cgi/image/` sources

Local `/cdn-cgi/image/` transformations forwarded the incoming `CF-Connecting-IP` header when fetching a source image from another host. Cloudflare-proxied origins reject such requests, so transforming their images failed with `ERROR 9408`. The header is now removed for cross-host sources, as it already was for cookies and credentials.
