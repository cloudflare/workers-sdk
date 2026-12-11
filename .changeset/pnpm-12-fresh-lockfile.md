---
"@cloudflare/autoconfig": patch
"@cloudflare/config": patch
"@cloudflare/deploy-helpers": patch
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/workers-auth": patch
"@cloudflare/workers-utils": patch
"create-cloudflare": patch
"miniflare": patch
"wrangler": patch
---

Update bundled third-party dependencies to their latest in-range versions

The workspace lockfile was regenerated from scratch with pnpm 12, so every bundled dependency now resolves to the newest version its declared range allows. No declared ranges changed. Notable updates include `postal-mime` 2.7 and `chokidar` 4.0.3 in Miniflare, and newer `semver`, `yaml`, `magic-string` and `mlly` releases across the CLI packages.
