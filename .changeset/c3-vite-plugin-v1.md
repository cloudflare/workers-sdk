---
"create-cloudflare": patch
---

Install Vite plugin v1 in templates that use a Wrangler configuration file

Vite plugin v2 doesn't load Wrangler configuration files, so these templates now install `@cloudflare/vite-plugin@^1.72.1` instead of the latest release. This keeps new projects working once v2 becomes the latest release.
