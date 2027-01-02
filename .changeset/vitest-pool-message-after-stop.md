---
"@cloudflare/vitest-plugin": patch
---

Ignore messages from a pool worker that has already stopped

Closing a pool worker's WebSocket takes a handshake, so a message already on its way can still arrive after the worker is stopped. That message used to throw an uncaught `Message received from Worker before initialisation` error, ending the whole Vitest run without a summary. The worker now removes its socket listeners before closing the socket, so such messages are dropped.
