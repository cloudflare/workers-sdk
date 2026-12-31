---
"@cloudflare/workers-utils": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"wrangler": minor
---

Add `cache.workers_shared_dictionary_mode` configuration for CacheW

Workers can now select a shared dictionary compression mode for cacheable Worker (CacheW) requests with `cache.workers_shared_dictionary_mode` in `wrangler.json` (or `cache.workersSharedDictionaryMode` in `cloudflare.config.ts`). Allowed values are `disabled`, `passthrough`, and `managed`.
