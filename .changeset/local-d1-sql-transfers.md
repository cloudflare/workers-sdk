---
"miniflare": minor
"@cloudflare/workers-utils": patch
---

Add D1 SQL import and export to the Local Explorer API

Local API clients can now initialize and upload an SQL import or download an SQL export through the running Miniflare instance. The routes use the Cloudflare API request and response formats and return transfer URLs hosted by Local Explorer.
