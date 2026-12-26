---
"@cloudflare/autoconfig": patch
---

Find workspace tooling for a Worker in a subdirectory of a workspace package

When a Worker lives in a directory inside a workspace package, without a `package.json` of its own, `cf build` and `cf deploy` now recognise it as part of the workspace. They use the workspace's package manager, and the `@cloudflare/vite-plugin` and Vite runner that the containing package or the workspace root declares, so the Worker doesn't need a duplicate `package.json`.
