---
"wrangler": patch
---

Accept HTTP-dates and ISO 8601 dates for `--expires` in local `r2 object put` and `r2 bulk put`

Local uploads read `--expires` as a number, so an HTTP-date such as `"Wed, 21 Oct 2026 07:28:00 GMT"` failed with an `Incorrect type for the 'cacheExpiry' field` error, and an ISO date such as `2026-10-21` was stored as a time in 1970. Local uploads now accept the same date formats as remote uploads, still treat a value made only of digits as milliseconds since the Unix epoch, and report a clear error for a value that isn't a date.
