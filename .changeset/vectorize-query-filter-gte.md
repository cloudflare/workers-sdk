---
"wrangler": patch
---

Accept the `$gte` operator in `wrangler vectorize query --filter`

Previously, the filter validation listed the operator as `gte` rather than `$gte`, so any field filtered with `$gte` was dropped from the query. With only one field the whole filter was discarded with a warning, and with several fields the `$gte` field was silently removed. `$gte` is now accepted like the other comparison operators, and `gte` without the `$` is rejected.
