---
"@cloudflare/autoconfig": patch
---

Recommend `cf deploy` flags for a Wrangler Durable Object code update strategy

`cloudflare.config.ts` can't express `durable_objects.code_update_strategy`, so migrating a Wrangler config still reports it for manual follow-up. The follow-up now gives the `cf deploy` command that keeps the strategy, for example `cf deploy --durable-objects-code-update-mode deferred --durable-objects-code-update-max-delay 30`, and adds `--mode <name>` for a strategy set in a Wrangler environment.
