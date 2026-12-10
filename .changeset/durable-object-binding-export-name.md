---
"@cloudflare/config": patch
---

Type a cross-Worker Durable Object binding as the class named by `exportName`

When `bindings.durableObject({ worker, exportName })` was written inline in `env`, its type was the union of every Durable Object class the referenced Worker exports. The binding is now typed as the class named by `exportName`, as Worker and Workflow bindings already were.
