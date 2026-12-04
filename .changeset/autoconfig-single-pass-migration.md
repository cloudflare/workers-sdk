---
"@cloudflare/autoconfig": minor
---

Migrate a project's Wrangler config when setting it up for cf

On cf, setting up a project that has a Wrangler config now migrates it to `cloudflare.config.ts` in the same step. The Wrangler config's settings are kept, and the framework's settings fill in only what it doesn't set. Nothing is written before setup is confirmed, and a Wrangler project without a framework is migrated without framework setup. Uncommitted Git changes are named in the setup question, or logged as a warning when there's nobody to ask, instead of stopping setup.
