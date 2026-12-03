---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Explain how to recover from an R2 bucket name conflict during automatic provisioning

If a Worker upload fails after creating a bucket, the next deploy can hit a name conflict. The error now identifies the bucket and binding, shows how to inspect the bucket, and explains how to select it or use an unused name in your project configuration.
