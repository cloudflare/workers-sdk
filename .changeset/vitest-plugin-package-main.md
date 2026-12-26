---
"@cloudflare/vitest-plugin": patch
---

Support a package entry point as the Worker's `main`

`main` was always read as a file path, so `"main": "@tanstack/react-start/server-entry"` failed with "Cannot find module". When no such file exists, `main` is now resolved as a package.
