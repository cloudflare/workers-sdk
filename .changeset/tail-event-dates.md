---
"@cloudflare/vite-plugin": patch
---

Keep `Date` and `bigint` values on tail events forwarded to a tail consumer in local dev

A tail event carrying a `bigint` (for example a `bigint` published on a diagnostics channel) no longer fails the whole forwarding call, and `Date` values such as `event.scheduledTime` reach a tail consumer as `Date` objects.
