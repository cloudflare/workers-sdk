---
"@cloudflare/vite-plugin": patch
---

Recommend v1 releases instead of `latest` in the compatibility date warning

When the requested compatibility date is newer than the bundled runtime supports, the plugin suggests upgrading to a newer version from npm. It now looks up the `latest-1` dist tag instead of `latest`, which will point to v2. v2 reads `cloudflare.config.ts` instead of Wrangler configuration files, so v1 no longer tells you to upgrade to it.

v1 maintenance releases are now published under the `latest-1` dist tag, so `latest` stays reserved for v2.
