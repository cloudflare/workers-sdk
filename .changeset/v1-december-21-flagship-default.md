---
"@cloudflare/vite-plugin": patch
---

Honour the caller's `defaultValue` for disabled Flagship flags in local bindings

When a Worker evaluates a disabled Flagship flag through its local binding, `getValue()` and the typed `get*Value()` methods now return the `defaultValue` it passes, and `get*Details()` returns details with that default as `value`, `reason: "DISABLED"` and no `variant`. The typed methods now also throw `defaultValue is required` when it is omitted. Direct evaluation through `admin.evaluateFlag` and the Local Explorer still returns the flag's `default_variation`.
