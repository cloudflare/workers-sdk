---
"@cloudflare/workers-auth": minor
---

Preserve unreachable auth-server errors on refresh and avoid blocking logout on failed revocation

- Surface unreachable auth-server errors during token refresh instead of collapsing network and TLS failures into `"Not logged in"`: `getOAuthTokenFromLocalState()` now rejects with `ErrorAuthServerUnreachable` (with the underlying transport error on `cause`) when refreshing an expired token cannot reach Cloudflare's auth server, and `LoginOrRefreshResult`, `requireAuth()`, and `fetchAllAccounts()` preserve that error on `error` / `cause`.
- Export `ErrorAuthServerUnreachable` from the package entrypoints so consumers can distinguish connectivity and TLS proxy failures from missing or invalid credentials.
- Enforce a 30-second timeout across OAuth and temporary preview account requests (including stalled response bodies), wrapping failures with the endpoint URL, timeout or error code, and original `cause`.
- Allow `logout()` to clear local credentials and caches with a warning when remote token revocation is unreachable, times out after 10 seconds, or returns an HTTP error, and attach Cloudflare Access headers when revoking against Access-protected auth domains.
