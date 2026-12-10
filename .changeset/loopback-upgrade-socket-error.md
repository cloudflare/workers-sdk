---
"miniflare": patch
---

Fix the host process crashing when a refused WebSocket upgrade's connection is reset

When Miniflare's internal loopback server refused a WebSocket upgrade, it left the connection without an error handler. If the other side then reset the connection, Node.js threw an unhandled `ECONNRESET` error and the process exited, which could kill a Vitest run with no summary. Socket errors on these connections are now handled, and the connection is closed once the refusal has been sent.
