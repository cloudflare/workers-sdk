---
"@cloudflare/config": patch
---

Allow `@cloudflare/config` to be loaded with `require()`

CommonJS code can now `require("@cloudflare/config")` on Node.js 20.19+ and 22.12+, which can load ES modules synchronously. Previously, `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
