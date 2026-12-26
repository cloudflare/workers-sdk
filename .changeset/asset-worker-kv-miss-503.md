---
"@cloudflare/workers-shared": patch
---

Return an uncacheable 503 instead of an empty 500 when a static asset in the manifest can't be read from storage

The asset worker previously returned an empty 500 with no headers when KV had no value for an asset listed in the manifest, or when every KV read for it failed. Both are temporary storage faults: KV can briefly report a stored asset as missing and caches that miss in the colo for up to 60 seconds. These requests now get a 503 with `Retry-After: 60` and `Cache-Control: no-store`, so clients and caches treat them as retryable and never store them. Other unexpected errors still return a 500.
