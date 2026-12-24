---
"miniflare": patch
---

Fix the next request hanging after a function `outboundService` or service binding responds without reading a large request body

When a Worker sent a large request body to a function `outboundService` or a function service binding, and the handler responded without reading all of it, or after cancelling it, the Worker's next request to the handler could hang and never reach it. Once the response has been sent, Miniflare now reads the rest of the request body, so the connection is free for the next request. A body the handler hasn't cancelled is kept in memory, so the handler can still read it later.
