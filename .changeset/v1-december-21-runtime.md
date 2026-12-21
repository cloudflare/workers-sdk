---
"@cloudflare/vite-plugin": patch
---

Update to the December 21 Workers SDK release

The plugin now uses Wrangler 4.176.1 (and requires at least that version as a peer dependency), Miniflare 5.20261217.0 with workerd 1.20261217.1, `@cloudflare/workers-utils` 0.67.1 and `@cloudflare/containers-shared` 0.30.1. Local development now pulls experimental Durable Object-managed Container images that set `jurisdictions` from the registry of their first jurisdiction, and the plugin passes each Worker's compliance configuration to select the registry for images without a registry host. `jurisdictions` isn't supported in the FedRAMP High compliance region. The local Artifacts simulator adds `repo.listRefs()` and an overloaded `repo.readTree(options?)`, and `readTree(hash)` and `readCommit(hash)` now match production's object-type handling and error codes. Miniflare keeps `Content-Encoding` and `Content-Length` on `dispatchFetch()` responses it can't decode, and asks origins only for content codings a Worker's `fetch()` can decode. The default compatibility date for projects without one is now 2026-12-17.
