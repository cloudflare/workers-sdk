---
"miniflare": patch
---

Always strip the internal `X-Mf-Additional-Response-Log` header from responses

Previously the header was only removed when `logRequests` was enabled, so it leaked into responses when `logRequests` was `false`.
