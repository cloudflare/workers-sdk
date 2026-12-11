---
"miniflare": patch
---

Only serve the unauthenticated module-fallback route on the loopback server to requests addressed to `localhost` or an IP address, so a DNS-rebound hostname cannot reach it.
