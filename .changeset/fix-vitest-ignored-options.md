---
"@cloudflare/vitest-plugin": patch
---

Warn when the Workers Vitest plugin ignores obsolete or unknown options. You can remove `isolatedStorage` and `singleWorker`, move your old `poolOptions.workers` settings into `cloudflareTest()`, and rename the still-supported `miniflare.cache` alias to `cacheAPI`. The missing-entrypoint error now points to `cloudflareTest({ main: ... })`.
