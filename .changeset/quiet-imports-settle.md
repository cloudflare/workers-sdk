---
"@cloudflare/vitest-plugin": patch
---

Fix imports hanging after a Durable Object is stopped during an `import()`

When a Durable Object was stopped while it was importing a module, for example by `ctx.abort()`, `reset()` or `abortAllDurableObjects()`, every later import of that module in the same test file waited forever, including imports made by the test itself. Module lookups and evaluations now run in the test runner's own Durable Object, so stopping the importing object no longer affects imports made by anything else.
