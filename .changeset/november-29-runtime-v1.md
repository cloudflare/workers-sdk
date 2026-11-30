---
"@cloudflare/vite-plugin": patch
---

Update the local runtime to the November 29 release

Update Miniflare to 5.20261129.0-beta and Wrangler to 4.170.0. Projects without an explicit compatibility date default to November 29, 2026. Local Artifacts keeps its Git port reserved during startup and stable across configuration reloads, avoiding intermittent address-in-use failures.
