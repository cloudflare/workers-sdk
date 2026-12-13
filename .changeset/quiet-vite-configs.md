---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Support Vite configs exported through a top-level `const`

When `export default config` refers to a top-level `const config = defineConfig(...)` that nothing else in the file uses, the Vite config rewrite now updates that `defineConfig()` call instead of failing.

This fixes `cf migrate` for TanStack Start apps and `wrangler setup` for Vite projects written this way.
