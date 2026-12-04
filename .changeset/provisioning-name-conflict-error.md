---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Explain how to recover from resource name conflicts during deploy

If a Worker upload fails after provisioning a resource, the next deploy can hit a name conflict. The error now identifies the Worker, binding, and resource. It shows how to inspect the existing resource and configure the binding to use it or a new resource.
