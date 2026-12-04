---
"@cloudflare/autoconfig": patch
---

Write `cloudflare.config.ts` with `defineConfig` when setup installs cf

Setting up a project for cf now writes the same `defineConfig` form as a migrated Wrangler config whenever the project has, or gets, cf as a dependency. A project without cf, such as a folder of static files with no package.json, keeps the type-only form, which loads without a local cf. A Next.js static export keeps its config without imports.
