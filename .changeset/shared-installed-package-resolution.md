---
"@cloudflare/autoconfig": minor
---

Export `resolveInstalledPackage()` for bounded package lookup

Consumers can pass autoconfig's ordered `nodeModulesPaths` to locate an installed package and read its manifest without searching unrelated parent directories. Vite command detection now uses the same exported helper, preserving nearest-install precedence and refusing to fall back past malformed manifests.
