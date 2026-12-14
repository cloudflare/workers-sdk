---
"@cloudflare/autoconfig": minor
"wrangler": minor
---

Enable logs, sampled traces and Issues for newly autoconfigured Workers with an entrypoint

Wrangler and cf now write the settings before the first build. Wrangler uploads available source maps without requiring every referenced map to exist. Assets-only sites and existing Worker configurations keep their settings. Tracing samples 5% of requests on average. Sampling is not a spending cap; usage charges may apply.
