---
"wrangler": patch
---

Reject cross-origin browser requests to remote preview

Validate browser request provenance and the local hostname before adding preview or Cloudflare Access credentials to remote requests. This prevents websites from using a running remote preview session to invoke the Worker's endpoints with the developer's credentials.
