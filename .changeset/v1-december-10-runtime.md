---
"@cloudflare/vite-plugin": patch
---

Update to the December 10 Workers SDK releases

The plugin now uses Wrangler 4.173.1 (and requires at least that version as a peer dependency), Miniflare 5.20261208.1 with workerd 1.20261208.1, and `@cloudflare/workers-utils` 0.64.0. This brings in the 2026-12-08 default compatibility date, local Artifacts management through the Local Explorer API and push, clone and fetch events, nested RPC namespaces on remote bindings, a fix for a host process crash when a refused WebSocket upgrade's connection is reset, and `send_email` messages with only `cc` or `bcc` recipients. Undici is now version 8, so Node.js 22.19.0 or later is required.
