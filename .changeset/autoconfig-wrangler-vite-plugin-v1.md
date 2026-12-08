---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Install Vite plugin v1 when configuring a project for Wrangler

Vite plugin v2 doesn't load Wrangler configuration files, so automatic configuration now installs `@cloudflare/vite-plugin@^1.72.1` instead of the latest release when it sets up a project for Wrangler. This keeps those projects working once v2 becomes the latest release. Projects set up for `cf` still install v2.
