---
"wrangler": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/workers-utils": minor
---

Include Worker source maps by default only when observability is enabled

Source maps are only used to show readable stack traces, so Wrangler now uploads them by default only when the Worker's config enables `observability` (logs, traces or Issues). This applies to `wrangler deploy`, `wrangler versions upload`, `wrangler preview` and `wrangler build --experimental-cf-build-output`. The Cloudflare Vite plugin likewise emits Worker source maps by default only when `observability` is enabled.

Set `upload_source_maps = true` (or Vite's `build.sourcemap`) to always include them, for example to get source-mapped stack traces in `wrangler tail` or Tail Workers without enabling observability. Set it to `false` to never include them.
