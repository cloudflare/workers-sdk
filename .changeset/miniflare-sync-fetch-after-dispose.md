---
"miniflare": patch
---

Fix `Miniflare#dispose()` sometimes blocking Node.js forever when a binding call is still running

If a binding call made through `getBindings()` or `getPlatformProxy()` was still in flight when `dispose()` ran, reading its result could send a synchronous request to the background thread that `dispose()` had already stopped. The main thread then waited for a reply that never came, so no timer, signal handler or test timeout could run. These calls now throw an `ERR_DISPOSED` error instead, and `dispose()` returns.
