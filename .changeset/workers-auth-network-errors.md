---
"@cloudflare/workers-auth": minor
---

Preserve unreachable auth-server errors on refresh and avoid blocking logout on failed revocation

- Added `getOAuthTokenFromLocalState({ throwOnUnreachable: true })` and exported `ErrorAuthServerUnreachable` so callers such as `cf` can distinguish TLS/network reachability failures during token refresh from invalid or missing credentials (defaults to `false` for backwards compatibility).
- Wrapped device-authorization and temporary-account `fetch()` calls (including response body reads) with a 30-second timeout and `ErrorAuthServerUnreachable` (preserving `cause`).
- Wrapped `logout()`'s `POST /oauth2/revoke` call in a 10-second timeout and error handler so a TLS, DNS, or connectivity failure logs a warning with the reason and still removes local credentials instead of trapping the user logged in.
