---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
---

Let callers pass their own follow-ups to `migrateBundler`

The new `followUps` option adds follow-ups from the caller's own migration steps, such as framework setup, to the result. Blocking ones are written to the TODO list in `cloudflare.config.ts`, like the bundler's own, so a migration whose setup failed stays marked as incomplete. `migrateWranglerToCf` in `@cloudflare/codemods` accepts the option too.
