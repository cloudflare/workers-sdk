---
"miniflare": patch
---

Ask origins only for content codings a Worker's `fetch()` can decode

A Worker's `fetch()` decodes only `gzip`, and `br` with the `brotli_content_encoding` compatibility flag. When a Worker sent an `Accept-Encoding` that lists another coding, such as `zstd`, Miniflare passed it on unchanged, so an origin that prefers `zstd` answered with a body the Worker couldn't read: `await response.text()` returned the compressed bytes. In production, Cloudflare asks origins only for codings the Worker can decode. Now Miniflare does the same: it drops the other codings from a Worker's outgoing `Accept-Encoding`, and asks for `br, gzip` (or `gzip`) when none is left:

```js
// The origin used to answer with zstd, which `text()` couldn't decode
const response = await fetch("https://example.com", {
	headers: { "Accept-Encoding": "zstd, br, gzip" }, // the origin now sees "br, gzip"
});
await response.text(); // the decoded html
```

A response the Worker returns without reading still passes through in the coding the origin chose.
