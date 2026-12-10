---
"miniflare": patch
---

Keep leading and trailing spaces in D1 database IDs sent through the Local Explorer

The Local Explorer's D1 `raw` endpoint passed the database ID on in an HTTP header, which drops leading and trailing spaces. A query for a database whose ID had them, such as `"seed "`, ran against `"seed"` instead. The ID now reaches the database unchanged.
