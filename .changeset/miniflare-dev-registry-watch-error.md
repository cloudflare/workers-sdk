---
"miniflare": patch
---

Keep Miniflare running when the dev registry watcher reports an error

Miniflare logs a warning when the filesystem watcher fails. Cross-process service bindings may miss subsequent registry changes.
