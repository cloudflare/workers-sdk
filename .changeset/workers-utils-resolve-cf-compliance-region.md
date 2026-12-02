---
"@cloudflare/workers-utils": minor
---

Add `resolveCfComplianceRegion` to `@cloudflare/workers-utils` and `@cloudflare/workers-utils/compliance`

It resolves the compliance region with cf's rule: `CLOUDFLARE_COMPLIANCE_REGION` takes precedence over the `complianceRegion` of a `cloudflare.config.ts`, which takes precedence over `public`. The result can be passed to the Cloudflare API helpers as the configured region, so they don't report an error because the regions differ, as `getCloudflareComplianceRegion` does for Wrangler.
