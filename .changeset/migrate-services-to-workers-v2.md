---
"@cloudflare/deploy-helpers": minor
"wrangler": patch
---

Migrate Worker metadata lookups and deletion off legacy `/workers/services/:name` endpoints

Worker tag lookups (`WRANGLER_CI_MATCH_TAG`, Email Routing reconciliation, `wrangler versions deploy`), `wrangler init --from-dash` existence checks, and `wrangler delete` now call the documented `/workers/workers/:name` endpoints.

`fetchWorkerConfig` and `downloadWorkerConfig` no longer accept the unused `environment` parameter and omit `&environment=` when listing `/workers/domains/records`, returning the same single-script result without the extra Worker metadata lookup.
