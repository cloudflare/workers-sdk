---
"@cloudflare/workers-shared": patch
"miniflare": patch
---

Stop browsers and caches from storing Workers Static Assets 404 responses

A `_headers` rule such as `/*` with `Cache-Control: public, max-age=31536000, immutable` also applied to 404 responses, so a browser could keep a transient 404 for a year, for example one served while a new deployment was still propagating. The asset worker now sets `Cache-Control: no-store` on every 404 it returns, including custom `404.html` pages, after applying `_headers`. Assets that are found keep their configured `Cache-Control`. This matches the behavior of Pages.
