---
"miniflare": patch
---

Throw the range-not-satisfiable error for local R2 `get()` ranges that start at the end of the object

Calling `R2Bucket.get()` with a `range` whose `offset` equals the object's size and a positive `length` (including `{ offset: 0, length: 1 }` on a zero-byte object) previously failed with `get: Unspecified error (0)`. It now throws `get: The requested range is not satisfiable (10039)`, the same error as the other unsatisfiable ranges.
