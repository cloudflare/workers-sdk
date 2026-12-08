---
"@cloudflare/vite-plugin": patch
---

Update to Wrangler 4.172.1 and Miniflare 5.20261207.1

The plugin now uses Wrangler 4.172.1 (and requires at least that version as a peer dependency) and Miniflare 5.20261207.1. Miniflare now follows WebSocket redirects itself without forwarding application credentials to external redirect targets, and closes the upgrade socket after a bodyless `204`, `205` or `304` response.
