---
"miniflare": patch
---

Return the caller's `defaultValue` when evaluating disabled Flagship flags via local bindings

When a Flagship flag has `enabled: false`, local `FlagshipBinding` typed evaluation methods (`get*Value` and `get*Details`) now return the caller's `defaultValue` with `reason: "DISABLED"`, preserved `metadata`, no `variant`, and no `TYPE_MISMATCH`, and throw `"defaultValue is required"` when `defaultValue` is omitted. Direct evaluation (`admin.evaluateFlag` / Local Explorer `/evaluate`) continues to return `default_variation`.
