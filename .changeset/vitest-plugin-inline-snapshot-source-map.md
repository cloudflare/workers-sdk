---
"@cloudflare/vitest-plugin": patch
---

Fix inline snapshots being updated in the wrong place with Vitest 5.1.1 and later

With these Vitest versions, stack traces inside the Workers runtime pointed at positions in the transformed test module rather than your source. A failing `toMatchInlineSnapshot()` was reported at the wrong line and column, and `vitest --update` could write the new value into a later test's snapshot, or nowhere at all, while still reporting it as updated. The plugin now passes each module's source map to the Workers runtime, so these positions map back to your source.
