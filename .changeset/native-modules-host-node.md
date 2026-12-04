---
"wrangler": patch
---

Fix bundling of `node:_stream_wrap` with `nodejs_compat` when running Wrangler on Node.js 26

Node.js 26 no longer ships `_stream_wrap` as a built-in module, so Wrangler failed to build Workers importing it with `Could not resolve "node:_stream_wrap"`, even though workerd provides the module natively. Wrangler now marks modules natively provided by workerd as external without checking whether the Node.js version running Wrangler also provides them.
