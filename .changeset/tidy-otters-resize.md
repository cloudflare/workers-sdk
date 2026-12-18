---
"miniflare": patch
---

Stop forwarding `CF-Connecting-IP` to cross-zone sources in `/cdn-cgi/image/`

The client address is edge metadata for the current zone. Passing it to another origin made that origin's Cloudflare front end reject the fetch with error 1000, so an external image source answered 403 and the resize failed with 9408. Same-zone sources still receive the header.
