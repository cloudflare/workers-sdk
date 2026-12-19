---
"miniflare": patch
---

Keep Miniflare running when the dev registry watcher fails

Miniflare now logs one warning, closes the watcher, and reads the dev registry every 2 seconds instead.
