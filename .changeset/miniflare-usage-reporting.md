---
"miniflare": minor
---

Count the usage of local invocations in local observability

With local observability enabled, Miniflare now counts what each invocation does: Worker and Durable Object requests, service binding calls, WebSocket messages, KV, R2, Queue and Durable Object storage calls, KV keys read, D1 and Durable Object SQLite rows read and written, and Queue messages delivered. It keeps one counter per Worker and meter in a new `usage` table of the trace store, which the Local Explorer's `/local/observability/query` route reads:

```sql
SELECT worker, meter, quantity FROM usage
```

Usage is counted for every invocation, even when the trace store drops spans under load, and `/local/observability/clear` clears it with the traces and logs. Counts come from the spans workerd emits for binding calls, so they also cover remote bindings.
