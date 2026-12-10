---
"wrangler": patch
---

Accept HTTP-dates and ISO 8601 dates for `--expires` in local `r2 object put` and `r2 bulk put`

Local uploads read `--expires` as a number, so an HTTP-date such as `"Wed, 21 Oct 2026 07:28:00 GMT"` failed with an `Incorrect type for the 'cacheExpiry' field` error, and an ISO date such as `2026-10-21` was stored as a time in 1970. Local uploads now accept HTTP-dates in that form and ISO 8601 dates (a date-time needs a time zone), and still treat a whole number as milliseconds since the Unix epoch. Any other value, including a date that doesn't exist, fails with a clear error before the upload starts.
