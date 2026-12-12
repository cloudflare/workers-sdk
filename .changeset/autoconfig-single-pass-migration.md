---
"@cloudflare/autoconfig": minor
---

Migrate a project's Wrangler config when setting it up for cf

On cf, setting up a project that has a Wrangler config now migrates it to `cloudflare.config.ts` in the same step. Its settings are kept unless the framework needs its own: a Nuxt project's `main`, which points at Nitro's build output, is replaced with Nuxt's server entry. Nothing is written before setup is confirmed, and a Wrangler project without a framework is migrated without framework setup.

`Framework.configure()` now receives the Worker config that setup starts from as `workerConfig`, and returns the final Worker config.
