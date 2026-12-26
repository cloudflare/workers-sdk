---
"@cloudflare/vitest-plugin": patch
---

Support Durable Object namespaces from `exports` in `listDurableObjectIds()`

Previously, passing a namespace from `import { exports } from "cloudflare:workers"`, such as `exports.Counter`, to `listDurableObjectIds()` failed with an internal `Expected to find bound name for namespace` assertion error, unless the same namespace was also bound in `env`. It now lists the IDs of Durable Objects defined by the current Worker whether you pass a namespace from `env` or from `exports`.
