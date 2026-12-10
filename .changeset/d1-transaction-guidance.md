---
"miniflare": patch
---

Point D1 transaction errors to `batch()`

When you run explicit transaction SQL such as `BEGIN TRANSACTION` or `SAVEPOINT` in local D1, Miniflare now points you to D1's `batch()` API instead of Durable Object storage methods. The same statements still fail.
