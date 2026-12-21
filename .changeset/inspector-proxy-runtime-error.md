---
"miniflare": patch
---

Handle errors on the inspector proxy's connection to the runtime

The inspector proxy now handles errors on its WebSocket to the runtime, such as a connection reset as the runtime shuts down, instead of letting them surface as an uncaught exception.
