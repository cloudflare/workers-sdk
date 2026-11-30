---
"@cloudflare/workers-utils": minor
---

Add `getComplianceRegionFallback` to `@cloudflare/workers-utils/compliance`

It takes the `complianceRegion` of a `cloudflare.config.ts` and returns it to pass to Cloudflare API helpers as a fallback for `CLOUDFLARE_COMPLIANCE_REGION`, or `undefined` when the variable is set. The environment variable then takes precedence, as in `cf`, instead of `getCloudflareComplianceRegion` reporting an error because the regions differ.
