---
"@cloudflare/autoconfig": minor
"wrangler": minor
---

Enable logs, sampled traces and Issues when autoconfig supplies the observability settings for a new Worker

Assets-only sites and existing Worker configurations keep their settings. Autoconfig also preserves settings written by frameworks. For example, Qwik’s adapter enables only logs.

When autoconfig enables tracing, setup explains in the terminal and in CI logs, including Workers Builds, that tracing samples 5% of requests on average. Sampling is not a spending cap; usage charges may apply.
