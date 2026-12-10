---
"miniflare": patch
---

Report missing keys in the Local Explorer's R2 bulk-delete API

Deleting objects through `DELETE /r2/buckets/{bucket_name}/objects` now matches the Cloudflare API when a key does not exist: the keys that exist are still deleted, but the response is `success: false` with `result: null` and one error per missing key, instead of reporting every key as deleted.
