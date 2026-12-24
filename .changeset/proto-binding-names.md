---
"@cloudflare/workers-utils": patch
---

Fix a crash when a binding or var is named `__proto__`

Validating a Wrangler config with a binding or `[vars]` key named `__proto__` previously threw `bindingsGroupedByName[bindingName].push is not a function`. Binding names are now grouped in a `Map`, so they can no longer collide with properties inherited from `Object.prototype`.
