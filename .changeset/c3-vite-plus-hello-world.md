---
"create-cloudflare": minor
---

Use Vite+ in the Hello World starters

The JavaScript and TypeScript Hello World starters now use [Vite+](https://viteplus.dev), with `vp test` for tests and a new `check` script that runs `vp check`. A single `vite.config` replaces `vitest.config` and `.prettierrc`, and the starters now set `"type": "module"`.

These starters require Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`, the versions that Vite+ supports. When Yarn 2 or later creates one of them, C3 configures the `node-modules` linker because Vite+ does not support Plug'n'Play.
