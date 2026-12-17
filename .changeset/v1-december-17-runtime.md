---
"@cloudflare/vite-plugin": patch
---

Update to the December 17 Workers SDK release

The plugin now uses Wrangler 4.176.0 (and requires at least that version as a peer dependency), Miniflare 5.20261216.0 with workerd 1.20261216.1, `@cloudflare/workers-utils` 0.67.0 and `@cloudflare/containers-shared` 0.30.0. Local development now pulls experimental Durable Object-managed Container images that set `jurisdictions` from the registry of their first jurisdiction, and the plugin passes each Worker's compliance configuration to select the registry for images without a registry host. `jurisdictions` isn't supported in the FedRAMP High compliance region. The local Artifacts simulator adds `repo.listRefs()` and an overloaded `repo.readTree(options?)`, and `readTree(hash)` and `readCommit(hash)` now match production's object-type handling and error codes. The default compatibility date for projects without one is now 2026-12-16.
