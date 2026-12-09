---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing to start when the `cf` config declares `exports.default`

Declaring the default entrypoint in `exports`, for example to set its cache options, made the dev wrapper emit an invalid `export const default` declaration, so `vite dev` failed with `Unexpected token 'default'`. The default entrypoint is now skipped when the wrapper declares named entrypoints, as it already is for bindings.
