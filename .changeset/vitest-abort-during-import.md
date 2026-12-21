---
"@cloudflare/vitest-plugin": patch
---

Fix later imports of a module hanging after a Durable Object was aborted while importing it

When a Durable Object was aborted by `ctx.abort()`, `reset()` or `abortAllDurableObjects()` while one of its dynamic `import()`s was in progress, every later import of that module in the same test file waited forever, from the test and from other Durable Objects. Vite's module runner shares an import that is in progress between everyone importing that module, and that shared work belonged to the aborted object's I/O context, so it never finished. Dynamic `import()`s now run inside the runner Durable Object, which lives for the whole test file, so an aborted object only stops waiting for its own import.
