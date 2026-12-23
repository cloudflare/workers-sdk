---
"@cloudflare/codemods": patch
---

Rename `@cloudflare/vitest-pool-workers` in pnpm, Yarn and Bun catalogs

`vitest:pool-workers-to-vitest-plugin` renamed a `catalog:` dependency in `package.json` but left the catalog entry with the old name or version, so the next install failed. It now updates the catalog entry too, including the ones in `pnpm-workspace.yaml` and `.yarnrc.yml`, and the `overrides` in `pnpm-workspace.yaml`.
