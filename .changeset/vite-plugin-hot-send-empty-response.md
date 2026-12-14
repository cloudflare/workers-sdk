---
"@cloudflare/vite-plugin": patch
---

Deliver `import.meta.hot.send()` messages from requests that return an empty response body

During `vite dev`, messages that a Worker sends with `import.meta.hot.send()` while handling a request now reach the Vite dev server even when the response body is empty, such as `new Response(null)` or an empty `202`.
