---
"@cloudflare/config": patch
---

Report invalid async config factories passed to `defineConfig`, `defineWorker`, and `defineContainer` as type errors

Previously, async factories and factories returning a promise type-checked without errors even when their result was not a valid configuration, such as a Worker without `compatibilityDate`. Factories returning a value that shares no properties with the expected type, such as `observability: { logs: true }`, were also accepted. Both are now type errors.
