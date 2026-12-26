---
"@cloudflare/vite-plugin": minor
---

Add `configPath` and `buildOutputRoot` options to `@cloudflare/vite-plugin`

`@cloudflare/vite-plugin` now accepts `configPath` to load a Cloudflare configuration file from a custom path instead of `<root>/cloudflare.config.ts`, and `buildOutputRoot` to write and read `.cloudflare/output/` under a custom directory instead of Vite's `root`. This lets multiple targets or parallel builds share one project root without colliding on configuration or Build Output paths.
