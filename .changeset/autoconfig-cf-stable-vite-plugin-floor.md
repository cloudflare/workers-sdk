---
"@cloudflare/autoconfig": patch
---

Require a stable Vite plugin v2 release for `cf` projects

`cf dev`, `cf build`, `cf deploy` and `cf previews deploy` now report an installed 2.0.0 release candidate or beta of `@cloudflare/vite-plugin` as incompatible, and suggest installing `@cloudflare/vite-plugin@^2.0.0`. Previously they accepted 2.0.0-beta.v.13 and later.
