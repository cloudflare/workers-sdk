---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
---

Point package.json `dev` and `deploy` scripts at cf when migrating from Wrangler

Migrated projects kept running `wrangler dev` and `wrangler deploy`, which ignore `cloudflare.config.ts` and fail to deploy React Router projects. The migration now changes `wrangler dev` to `cf dev`, and `wrangler deploy`, alone or after the project's build script, to `cf deploy`, which runs the build itself. Scripts with Wrangler flags or other steps are left unchanged.
