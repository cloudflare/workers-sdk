---
"@cloudflare/vite-plugin": patch
---

Fix source phase imports of WebAssembly modules with Vite 8.4.0 and later

Workers that use `import source mod from "./mod.wasm"`, including the output of Rust's `worker-build`, built without errors but failed to start. Since version 8.4.0, Vite rewrites these imports to `./mod.wasm?source`, and its loader reads and compiles the file at runtime, which the Workers runtime doesn't allow. The plugin now handles `.wasm?source` as well, so `mod` is a compiled `WebAssembly.Module`.
