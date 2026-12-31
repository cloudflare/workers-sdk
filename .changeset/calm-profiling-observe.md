---
"@cloudflare/config": minor
"@cloudflare/workers-utils": minor
"wrangler": minor
---

Add support for configuring Worker profiling with `observability.profiling.enabled`

Wrangler now validates and uploads the profiling setting alongside the existing logs, traces, and Issues observability options. Profiling requires logs or traces to be enabled. The experimental configuration format supports the equivalent `observability.profiling.enabled` option.
