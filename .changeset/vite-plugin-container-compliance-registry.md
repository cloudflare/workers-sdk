---
"@cloudflare/vite-plugin": patch
---

Select the Container registry from the Worker's compliance configuration

Local development now pulls experimental Durable Object-managed Container images that set `jurisdictions` from the registry of their first jurisdiction, and the plugin passes each Worker's compliance configuration to select the registry for images without a registry host. `jurisdictions` isn't supported in the FedRAMP High compliance region.
