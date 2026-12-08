---
"@cloudflare/vite-plugin": minor
---

Release Vite plugin v2

Vite plugin v2 is now stable. Releases are published under the `latest` npm dist-tag instead of `rc`, so installing `@cloudflare/vite-plugin` without a version now installs v2. Vite plugin v2 loads configuration from `cloudflare.config.ts` and doesn't support Wrangler configuration files. To migrate a project that uses a Wrangler configuration file, run `npx cf migrate`. This converts the Wrangler configuration to `cloudflare.config.ts` and installs Vite plugin v2.
