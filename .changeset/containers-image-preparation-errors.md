---
"@cloudflare/containers-shared": patch
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Surface the actual cause of Container image preparation errors instead of reporting every HTTP 403 as "Container image preparation is not enabled for this account"

Previously, any HTTP 403 from `POST /containers/image-preparations` was mapped to a hardcoded `"Container image preparation is not enabled for this account"` message, hiding whether the rejection came from an API token missing the "Workers Containers Write" permission or from a specific Containers API rejection (such as a missing account capability or cross-account image).

The Containers API client now preserves Cloudflare v4 `errors` metadata on `ApiError`, and image preparation error handling distinguishes API Gateway authentication/permission failures from Containers Coordinator rejections while surfacing the underlying API error message, error code, and request ID.
