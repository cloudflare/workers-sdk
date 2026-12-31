---
"@cloudflare/workers-shared": patch
"miniflare": patch
"@cloudflare/pages-shared": patch
"@cloudflare/vite-plugin": patch
---

Match production UTF-8 byte order for dynamic `_redirects` rules in Workers Static Assets

The Workers Static Assets deploy pipeline serializes dynamic `_redirects` rules with Go JSON encoding, which sorts rule path keys by UTF-8 bytes (`*` and `:` sort before ASCII letters). Previously `constructRedirects` preserved file order locally, so `wrangler dev` and Vite dev could match a different rule than production when multiple dynamic rules matched the same path.

`constructRedirects` now accepts `mode: "pages" | "workers-static-assets"`, mirroring `constructHeaders`. Pages continues to preserve file order, while Workers Static Assets sorts dynamic `rules` by UTF-8 byte order using the shared `orderRulesForAssetWorker` helper.
