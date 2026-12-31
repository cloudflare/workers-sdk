---
"@cloudflare/workers-utils": patch
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/test-server": patch
"wrangler": patch
---

Stop inferring a bogus host from hostless or uppercase-scheme route patterns

`getHostFromUrl` only recognised a hostless route when it started with exactly `*/`, `http://*/` or `https://*/`, and only stripped lowercase schemes. Patterns such as `/api/users`, `**/api/users` or `*./api/users` were reported as having the host `api`, and patterns such as `HTTP://*/api/users` or `HTTPS://www.example.com/*` as having the host `http` or `https`. It now matches the scheme case-insensitively and returns `undefined` when nothing is left of the host once wildcards are removed, so callers such as `wrangler dev` fall back to the route's `zone_name` as they already do for `*/*`.
