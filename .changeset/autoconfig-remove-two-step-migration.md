---
"@cloudflare/autoconfig": minor
---

Remove `migrateWranglerConfig` and `migrateBundler`

On cf, `runAutoConfig` migrates a project's Wrangler config in the same pass, and the `wrangler-to-cf` codemod now uses it too, so nothing calls the two-step migration any more. Their option types, `WranglerConfigMigrationOptions` and `BundlerMigrationOptions`, are removed with them. Call `getDetailsForAutoConfig` and `runAutoConfig` with the cf target instead.
