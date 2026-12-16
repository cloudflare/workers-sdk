---
"@cloudflare/vite-plugin": patch
---

Update to the December 16 Workers SDK release

The plugin now uses Wrangler 4.175.0 (and requires at least that version as a peer dependency), Miniflare 5.20261210.1 with workerd 1.20261210.1, and `@cloudflare/workers-utils` 0.66.0. Miniflare now always allows same-host `/cdn-cgi/image/` sources alongside `allowed_origins`, matching production.
