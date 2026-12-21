---
"wrangler": patch
---

Stream compressed html responses in `wrangler dev`

`wrangler dev` ran every html response through `HTMLRewriter` to add its live reload script, even with live reload off, and sent it on with its `Content-Encoding`. Rewriting decodes the html, and the runtime then encoded it again in a way that held a streamed response back until it ended. Now html passes through untouched when live reload is off, and with live reload on, the rewritten html is sent on decoded, so Miniflare can compress it as it streams.
