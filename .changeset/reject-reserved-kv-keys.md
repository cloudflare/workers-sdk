---
"@cloudflare/local-explorer-ui": patch
"miniflare": patch
---

Reject reserved KV keys in Local Explorer

Local Explorer now shows a validation error when you enter `.` or `..` while adding or renaming a KV key. Previously, the form allowed these names even though Miniflare rejected them on save.
