---
"miniflare": patch
"@cloudflare/workers-utils": patch
---

Speed up matching module rules against long module paths

Globs starting with `**/*`, such as Wrangler's default module rules (`**/*.txt`, `**/*.wasm` and so on), are now anchored at the start of the path. They match exactly the same paths as before, but no longer take time quadratic in the path's length to reject a path that doesn't match, which slowed down `@cloudflare/vitest-pool-workers` runs with many long `node_modules` paths.
