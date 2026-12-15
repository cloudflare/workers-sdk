---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing when a Worker dependency imports a package directory with no `index.js`

Dependencies such as `superagent@4.1.0`, which calls `require('../..')`, made `vite dev` fail with `Could not resolve '../..'` during dependency optimization. Unless the optimizer already sets `mainFields`, Worker dependencies are now pre-bundled with the environment's `resolve.mainFields`, followed by `main` if it is missing.
