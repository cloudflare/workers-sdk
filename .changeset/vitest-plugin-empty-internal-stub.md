---
"@cloudflare/vitest-plugin": patch
---

Ship the empty stub module used for dependencies that a `browser` field maps to `false`

When a package's `browser` field maps a dependency to `false`, as postcss does for `source-map-js`, a `require()` of it is redirected to an empty stub module. That stub was missing from the published package, so the `require()` failed with `No such module`. It is now built and published.
