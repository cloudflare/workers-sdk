---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Show the user's configuration filename in Workers Builds validation errors

When a Workers Builds deployment fails because the Worker name, `account_id`, or target Worker does not match the build configuration, error messages now reference your actual configuration file (such as `cloudflare.config.ts`, `wrangler.jsonc`, or a custom config path) instead of `wrangler.json`.
