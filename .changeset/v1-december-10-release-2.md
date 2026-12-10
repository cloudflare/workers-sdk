---
"@cloudflare/vite-plugin": patch
---

Update to the second December 10 Workers SDK release

The plugin now uses Wrangler 4.173.1 (and requires at least that version as a peer dependency) and Miniflare 5.20261208.1. This brings in local Artifacts management through the Local Explorer API, nested RPC namespaces on remote bindings, and a fix for a host process crash when a refused WebSocket upgrade's connection is reset.
