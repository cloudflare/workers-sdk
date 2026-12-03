---
"@cloudflare/workers-shared": patch
"@cloudflare/vite-plugin": minor
"miniflare": patch
---

Apply the headers of every `_headers` block for a repeated Workers Static Assets path

Workers Static Assets local development now merges repeated path blocks like production: repeated header names are combined in file order, and `!` unsets are applied before all assignments for that path, even when the unset appears in a later block. Pages still uses only the last valid block for a repeated path, matching hosted Pages.

For Workers Static Assets, when multiple distinct paths match a request, local development now applies those rules in sorted path-key order rather than file order, matching the production deploy pipeline. This also applies to the experimental `_headers` support in Vite dev, so it agrees with Vite preview. Pages retains its existing ordering for distinct paths.
