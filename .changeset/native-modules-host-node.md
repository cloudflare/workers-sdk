---
"wrangler": patch
---

Fix bundling of `node:_stream_wrap` with `nodejs_compat` when running Wrangler on Node.js 26

Node.js 26 no longer ships `_stream_wrap` as a built-in module, so Wrangler failed to build Workers that import it with `Could not resolve "node:_stream_wrap"`, even though the Workers runtime provides the module natively. Such Workers now build on every supported Node.js version.
