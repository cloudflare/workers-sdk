---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
---

Point package.json `dev` and `deploy` scripts at cf when migrating from Wrangler

Migrated projects kept running `wrangler dev` and `wrangler deploy`, which ignore `cloudflare.config.ts` and fail to deploy React Router projects. The migration now changes them to `cf dev` and `cf deploy`, keeping any steps before `wrangler deploy` and leaving scripts with Wrangler flags unchanged. Projects that built with the Vite plugin get `cf deploy --prebuilt`, because their `wrangler deploy` deployed an existing build; callers of `migrateBundler` that add the plugin during setup can pass `usedVitePlugin` from before setup.
