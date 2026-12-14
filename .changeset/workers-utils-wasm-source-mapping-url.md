---
"@cloudflare/workers-utils": minor
---

Add `getWasmSourceMappingUrl` and `setWasmSourceMappingUrl`, which read and rewrite the URL in a WebAssembly module's `sourceMappingURL` custom section

Wrangler and the Vite plugin both use them to find a WebAssembly module's source map.
