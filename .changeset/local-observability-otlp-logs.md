---
"miniflare": patch
---

Show precise log timestamps in local observability

With local observability on, logs in the Local Explorer now have precise timestamps, and are no longer dropped when many arrive at once. Exceptions passed to `span.recordException()` are logged as errors again, even when the span itself didn't fail. A request's logs now appear once it ends, so those of an open stream or WebSocket aren't shown until it closes.

workerd now exports logs directly to Miniflare's collector, as it already does spans, so Miniflare no longer turns on the `streaming_tail_worker` compatibility flag for your Workers. Streaming tail workers you configure yourself still receive logs.
