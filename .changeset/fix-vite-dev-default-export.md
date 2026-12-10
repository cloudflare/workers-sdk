---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing to start when the default entrypoint is declared in `exports`

Previously, declaring `exports.default` (for example, to configure its cache settings) caused `vite dev` to fail with `SyntaxError: Unexpected token 'default'`. The dev server now starts correctly with this configuration.
