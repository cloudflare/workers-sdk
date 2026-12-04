---
"wrangler": minor
---

Export `PlatformProxyCfProperties`, the default Cloudflare request metadata type for `getPlatformProxy()`. Inferred proxy results now emit portable TypeScript declarations, including in projects that do not install `@cloudflare/workers-types` themselves.

Wrangler now installs the exact version of `@cloudflare/workers-types` its declarations were built against, instead of declaring it as an optional peer dependency. Projects can still choose their own version for Worker code.
