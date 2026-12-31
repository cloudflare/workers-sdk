---
"miniflare": patch
---

Don't report an error when the runtime stops while the inspector proxy is still connecting to it

Disposing or reloading Miniflare right after it became ready could log `connect ECONNREFUSED`, because the inspector proxy's connection to the runtime was still being made when the runtime stopped.
