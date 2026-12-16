---
"miniflare": patch
---

Always allow same-host `/cdn-cgi/image/` sources alongside `allowed_origins`

This matches production, which now always accepts sources from the Worker's own zone, even when `allowed_origins` is set.
