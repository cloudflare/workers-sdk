---
"@cloudflare/workers-shared": patch
"@cloudflare/pages-shared": patch
"@cloudflare/vite-plugin": patch
"miniflare": patch
---

Apply the headers of every `_headers` block when the same path appears more than once

Previously, when a `_headers` file had more than one block for the same path, local development only applied the last block's headers. Local development now merges the blocks like Workers Static Assets does in production: repeated header names are combined in file order, and `!` unsets are applied before all assignments for that path, even when the unset appears in a later block.

For Workers Static Assets, when multiple distinct paths match a request, local development now applies those rules in sorted path-key order rather than file order, matching the production deploy pipeline. This also applies to the experimental `_headers` support in Vite dev, so it agrees with Vite preview. Pages retains its existing ordering for distinct paths.
