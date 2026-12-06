---
"@cloudflare/vite-plugin": patch
---

Stop `vite preview` logging a line for every request

`vite dev` already turned off Miniflare's per-request log lines, but `vite preview` did not, so every request printed a line such as `GET /hello 200 OK (1ms)`. Preview now matches dev and logs no request lines.
