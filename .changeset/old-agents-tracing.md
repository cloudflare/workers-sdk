---
"@cloudflare/autoconfig": patch
"@cloudflare/codemods": patch
---

Skip the retired `observability.agents` setting when migrating Wrangler configuration to `cf`

Previously, `cf migrate` copied this setting into `cloudflare.config.ts`, where it failed validation. Migration now preserves the other observability settings and explains how to set up agent tracing with an `otlp` binding.
