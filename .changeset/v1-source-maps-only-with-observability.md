---
"@cloudflare/vite-plugin": minor
---

Emit Worker source maps by default only when observability is enabled

Source maps are only used to show readable stack traces, so the plugin now generates Worker source maps by default only when the Worker's config enables `observability` (logs, traces or Issues). Vite's `build.sourcemap` or the Worker's `upload_source_maps` still override the default, so set either to `true` to always emit source maps, for example to get source-mapped stack traces in `wrangler tail` or Tail Workers without enabling observability.
