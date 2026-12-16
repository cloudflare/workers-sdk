---
"@cloudflare/vite-plugin": patch
---

Respect package `browser` mappings during Worker dependency optimization when `resolve.mainFields` includes `browser`

Previously, `vite dev` could pre-bundle a dependency’s Node.js runtime files even when `vite build` selected their browser replacements. Worker environments that opt in to `browser` mappings now apply them during dependency optimization on Vite 7 and 8. The default entry fields and export conditions are unchanged.
