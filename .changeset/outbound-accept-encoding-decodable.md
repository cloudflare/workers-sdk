---
"miniflare": patch
---

Ask origins only for content codings a Worker's `fetch()` can decode

When a Worker requested `zstd`, Miniflare forwarded it to the origin, and `response.text()` could return compressed bytes instead of text. For ordinary subrequests, Miniflare now negotiates `gzip` over HTTP and `gzip, br` over HTTPS when the Worker enables Brotli, like the production proxy. It retains a supported `Content-Encoding` when the Worker explicitly accepts it; otherwise the Worker receives the decoded body without that header.

```js
const response = await fetch("https://example.com", {
	headers: { "Accept-Encoding": "zstd" },
});
await response.text(); // the decoded html
```

Local dev proxy requests keep the original header. HTTPS `GET` range requests also keep it when the Worker enables Brotli, matching the uncached production path.

As in production, Miniflare decodes unaccepted gzip and Brotli responses even when the origin capitalizes `Content-Encoding`, and leaves explicitly accepted uppercase encodings and their bytes intact. It does not rewrite the encoding or offsets of a `206` response; reading a partial gzip stream can still fail to decompress, as it does in production.
