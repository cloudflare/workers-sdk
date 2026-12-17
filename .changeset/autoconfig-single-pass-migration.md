---
"@cloudflare/autoconfig": minor
---

Migrate a project's Wrangler config when setting it up for cf

On cf, setting up a project that has a Wrangler config now migrates it to `cloudflare.config.ts` in the same step. The framework's entry point replaces the Wrangler `main`, and frameworks keep a `main` that is the project's own Worker. The framework's other settings fill in the ones the Wrangler config doesn't set, in each environment and preview too. Nothing is written before setup is confirmed, and a Wrangler project without a framework is migrated without framework setup.

`Framework.configure()` can now return `entrypoint: null` for a Worker without server code, and any `followUps` that the config needs. `migrateWranglerConfig()` takes these settings as `frameworkSettings`.
