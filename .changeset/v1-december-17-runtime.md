---
"@cloudflare/vite-plugin": patch
---

Update to the December 17 Workers SDK release

The plugin now uses Wrangler 4.176.0 (and requires at least that version as a peer dependency), Miniflare 5.20261216.0 with workerd 1.20261216.1, `@cloudflare/workers-utils` 0.67.0 and `@cloudflare/containers-shared` 0.30.0. Durable Object-managed Container images with `jurisdictions` are now pulled from the registry for their jurisdiction, so the plugin passes each Worker's compliance configuration when preparing them for local development. The default compatibility date for projects without one is now 2026-12-16.
