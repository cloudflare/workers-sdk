---
"@cloudflare/workers-auth": minor
---

Preserve unreachable auth-server errors on refresh and avoid blocking logout on failed revocation

- Propagated `ErrorAuthServerUnreachable` (with `cause` preserved) from `getOAuthTokenFromLocalState()` and attached it on `LoginOrRefreshResult` / `requireAuth()` / `fetchAllAccounts()` when the auth server cannot be reached during token refresh, instead of collapsing network and TLS failures into `"Not logged in"`.
- Exported `ErrorAuthServerUnreachable` with a standard `name` and `toString()`.
- Added `fetchAuthEndpoint()` with a 30-second timeout covering both headers and response body reads (returning a `BufferedResponse` without rebuilding a synthetic `Response`), wrapping OAuth endpoint failures in `ErrorAuthServerUnreachable` and temporary-account provisioning failures in `FatalError` with `cause` preserved.
- Wrapped `logout()`'s `POST /oauth2/revoke` call in a 10-second timeout and error handler that cancels unread response bodies, clears local credentials before reporting any remote revocation warning, and still purges local state when revocation fails.
