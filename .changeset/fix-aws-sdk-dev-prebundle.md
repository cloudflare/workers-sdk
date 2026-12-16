---
"@cloudflare/vite-plugin": patch
---

Fix Workers using AWS SDK v3 clients failing in `vite dev` with Vite 8

Previously, the dev dependency optimizer ignored the `browser` field's file mappings, so packages such as `@aws-sdk/client-s3` and `@aws-sdk/client-dynamodb` were pre-bundled with their Node runtime config. Constructing a client then threw `... is not a function`. The optimizer now honours the `browser` field, matching the `browser` export condition that was already enabled.
