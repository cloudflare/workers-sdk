---
"wrangler": patch
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/test-server": patch
"@cloudflare/workers-utils": patch
---

Add `WRANGLER_EDGE_PREVIEW_URL` to send remote preview requests to a local test server

Remote development and remote bindings normally send requests to the Worker's preview host on Cloudflare's network. Setting `WRANGLER_EDGE_PREVIEW_URL` to an origin such as `http://127.0.0.1:8787` sends them there instead, with the same preview token header, so end-to-end tests can use a local server that stands in for Cloudflare's network. Wrangler does not request Cloudflare Access headers for this origin, and only accepts `http:` origins on loopback addresses so the preview token is not sent in cleartext over the network.

This variable is intended for internal testing.
