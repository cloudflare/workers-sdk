---
"@cloudflare/vitest-plugin": patch
---

Fix source phase imports of WebAssembly modules with Vite 8.4.0 and later

Tests that use `import source mod from "./mod.wasm"` failed during collection with a `no such file or directory` error. Since version 8.4.0, Vite rewrites these imports to `./mod.wasm?source`, and its loader reads and compiles the file at runtime, which the Workers runtime doesn't allow. The pool now loads `.wasm?source` imports as compiled modules, so `mod` is a `WebAssembly.Module`.
