---
"@cloudflare/workers-auth": patch
---

Name `CLOUDFLARE_COMPLIANCE_REGION` in the FedRAMP High OAuth login error whenever it's set

`cf`, the Cloudflare Vite and Vitest plugins and `@cloudflare/test-server` pass the compliance region they resolved from `CLOUDFLARE_COMPLIANCE_REGION` as the configured region, so the error named the `compliance_region` configuration property even when only the environment variable was set.
