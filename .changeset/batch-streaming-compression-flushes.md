---
"miniflare": patch
---

Speed up large compressed responses in local development

When a client accepts `gzip` or `br`, Miniflare compresses a Worker's response as it streams. It flushed the encoder after every chunk the Worker wrote, which made a large response take several times longer to arrive in full. Now the first chunk is still flushed at once, and the chunks that follow it within a 10ms window are flushed together when the window ends, or sooner each time 1 MiB has been written since the last flush. Streamed pages still arrive promptly.
