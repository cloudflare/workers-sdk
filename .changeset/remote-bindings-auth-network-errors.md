---
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/test-server": patch
---

Preserve auth-server reachability errors and enforce request timeouts during remote-bindings startup

- Fail fast with a 30-second timeout instead of hanging indefinitely when refreshing expired OAuth credentials during remote-bindings startup.
- Preserve both the auth-refresh guidance and the underlying auth-server error details (such as timeout deadlines and network error codes) when starting a remote proxy session fails, rather than collapsing or blanking the message on `TimeoutError` or dual-stack `AggregateError` causes.
