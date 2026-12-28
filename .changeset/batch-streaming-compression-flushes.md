---
"miniflare": patch
---

Speed up large compressed responses in local development

When a client accepts `gzip` or `br`, Miniflare compresses a Worker's response as it streams. It flushed the encoder after every chunk the Worker wrote, which made a large response take several times longer to arrive in full. Now the first chunk is still flushed at once, and chunks that follow in quick succession share a flush, which runs 10ms after the previous one, or sooner once 1 MiB has been written since. Streamed pages still arrive promptly.
