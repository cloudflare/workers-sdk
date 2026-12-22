---
"@cloudflare/vite-plugin": patch
---

Select the Container registry from the Worker's compliance configuration

Local development now pulls prebuilt images for experimental Durable Object-managed Containers that set `jurisdictions` from the registry of their first jurisdiction, and the plugin passes each Worker's compliance configuration to select the registry for prebuilt images without a registry host. Images built from a Dockerfile are still built locally, and `vite build` now keeps their `jurisdictions` in the generated Wrangler config so `wrangler deploy` pushes them to the right registries. `jurisdictions` isn't supported in the FedRAMP High compliance region.
