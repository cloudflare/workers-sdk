---
"@cloudflare/vite-plugin": patch
---

Update to the December 3 Workers SDK release

The plugin now uses Wrangler 4.171.0 (and requires at least that version as a peer dependency), Miniflare 5.20261201.0-beta with workerd 1.20261201.1, and `@cloudflare/workers-utils` 0.61.0. This brings in the 2026-12-01 compatibility date, local Workflow `create()` and `createBatch()` errors that match production, and the `Content-Encoding` and connection cleanup fixes for rejected WebSocket upgrades.
