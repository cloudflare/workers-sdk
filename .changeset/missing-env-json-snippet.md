---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Show a JSON snippet for a missing `--env` environment when the config file is `wrangler.json` or `wrangler.jsonc`

Previously, when `--env` named an environment that the configuration did not define, the error always suggested adding a TOML `[env.<name>]` table, even for JSON and JSONC configuration files where that syntax is invalid. The suggestion now matches the configuration file's format, and when a JSON config already has an `env` object it says to add the new environment there rather than adding a second `env` property. The output for `wrangler.toml` is unchanged.
