---
"miniflare": patch
---

Stream responses that Miniflare compresses for the client

When a client accepts `gzip` or `br` and a Worker returns a streamed `text/html` (or other compressible) response, Miniflare compresses it, as Cloudflare does in production. It did so by setting `Content-Encoding`, which makes workerd compress with an encoder that only flushes for `text/event-stream`. So a streamed response, such as a server-rendered page sent in chunks, reached the client only once its body ended. Now Miniflare compresses these responses itself, flushing after every chunk, so they stream in local development as they do in production.
