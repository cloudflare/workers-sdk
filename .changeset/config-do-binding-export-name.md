---
"@cloudflare/config": patch
---

Type a Durable Object binding to another Worker by its `exportName`

When `bindings.durableObject()` referenced another Worker that exports several Durable Object classes, `exportName` was widened to a plain string, so the binding was typed as the union of every class. It now keeps the literal `exportName`, so the binding is typed as the one class it names.
