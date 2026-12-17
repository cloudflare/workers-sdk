---
"@cloudflare/vite-plugin": patch
---

Update to the third December 10 Workers SDK release

The plugin now uses Wrangler 4.174.0 (and requires at least that version as a peer dependency), Miniflare 5.20261210.0 with workerd 1.20261210.1, and `@cloudflare/workers-utils` 0.65.0. This brings in the 2026-12-10 default compatibility date, local Stream `clip()` and `generateToken()` options, local Explorer KV key metadata, R2 bulk deletes that report missing keys, local observability spans exported directly by workerd (while local observability is on, a streaming tail worker configured locally no longer receives `spanOpen` and `spanClose` events), stricter `send_email` address validation that matches production, and faster module rule matching for long paths.
