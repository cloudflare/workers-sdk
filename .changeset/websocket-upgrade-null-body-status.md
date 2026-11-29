---
"miniflare": patch
---

Fix a crash when a Worker answers a WebSocket upgrade with a 204, 205, or 304 response

`dispatchFetch()` built the upgrade response with the response stream as its body, which `undici` rejects for null body statuses. That error was thrown inside a `ws` event listener, so it escaped as an uncaught exception and crashed the process before the caller could handle it. The Worker's status and headers are now returned with an empty body, and the unused connection is closed.
