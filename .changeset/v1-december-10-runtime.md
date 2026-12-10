---
"@cloudflare/vite-plugin": patch
---

Update to the December 10 Workers SDK release

The plugin now uses Wrangler 4.173.0 (and requires at least that version as a peer dependency), Miniflare 5.20261208.0 with workerd 1.20261208.1, and `@cloudflare/workers-utils` 0.64.0. This brings in the 2026-12-08 default compatibility date, local Artifacts push, clone and fetch events, and `send_email` messages with only `cc` or `bcc` recipients. Undici is now version 8, so Node.js 22.19.0 or later is required.
