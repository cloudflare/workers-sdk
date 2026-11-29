---
"@cloudflare/deploy-helpers": patch
---

Avoid false deploy conflicts when you add fields to an existing binding or set local-only D1 options.

The deploy comparison now ignores D1 migration and preview settings, and it ignores the database name when you specify an ID. Changing existing remote values or removing bindings still triggers the conflict guard.
