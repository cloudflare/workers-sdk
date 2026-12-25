---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` crashing with `SyntaxError: Invalid or unexpected token` when a Worker uses standard decorators on Vite 7

With Vite 7, esbuild can leave `@decorator` syntax in Worker modules, for example when the tsconfig `target` is `ES2022`, and workerd can't parse it. Decorators are now always lowered in Worker environments.
