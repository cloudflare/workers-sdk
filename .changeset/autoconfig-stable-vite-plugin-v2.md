---
"@cloudflare/autoconfig": patch
"@cloudflare/codemods": patch
---

Install the stable Vite plugin v2 when setting up or migrating a project for `cf`

Automatic configuration and the Wrangler-to-`cf` migration now install `@cloudflare/vite-plugin@^2.0.0` instead of `^2.0.0-rc.0`. The migration now treats an installed 2.0.0 release candidate as outdated and upgrades it to a stable release.
