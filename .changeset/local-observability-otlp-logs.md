---
"miniflare": patch
---

Capture local observability logs over OTLP

With local observability on, workerd now exports console logs to Miniflare's collector over OTLP, as it does spans. Miniflare no longer attaches a streaming tail consumer to your Workers and Workflows, and no longer turns on the `streaming_tail_worker` compatibility flag for them.

Logs in the Local Explorer now have precise timestamps, and logs are no longer dropped when many arrive at once. Uncaught exceptions and each invocation's request line are still shown as logs.
