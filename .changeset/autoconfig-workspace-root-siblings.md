---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Fix framework detection for an application at the root of a workspace

When a workspace root is also one of its workspace packages, `wrangler setup`, `wrangler deploy` and `cf build` now only consider the root application's frameworks. Before, frameworks found in the other workspace packages were also considered, which in CI could fail with "multiple frameworks were found".
