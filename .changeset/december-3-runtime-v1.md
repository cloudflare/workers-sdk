---
"@cloudflare/vite-plugin": patch
---

Update the local runtime to the December 3 release

Update Miniflare to 5.20261203.0-beta and require Wrangler 4.171.1 or newer. Projects without an explicit compatibility date default to December 3, 2026. Local tail events forwarded to a tail consumer now keep their `Date` values, and a `bigint` in a tail event no longer fails the whole forwarding call.
