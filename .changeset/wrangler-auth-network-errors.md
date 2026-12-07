---
"wrangler": patch
---

Improve network error handling during auth refresh, login, temporary account creation, and logout

- Show the underlying auth-server reachability error in `wrangler auth token` instead of falsely reporting `"Not logged in"` when `dash.cloudflare.com` cannot be reached during token refresh.
- Thread `ErrorAuthServerUnreachable` as `cause` through `requireLoggedIn` and remote dev login failures, and walk full `cause` and `AggregateError` chains in Wrangler's error handler so corporate proxy certificate warnings (including `DEPTH_ZERO_SELF_SIGNED_CERT` and `CERT_UNTRUSTED`), Cloudflare DNS guidance (without blaming Cloudflare for broken proxy hostnames), and timeout classification (including `AbortSignal.timeout()` `TimeoutError`) work consistently.
- Allow `wrangler logout` to remove local credentials with a warning when the remote token revocation endpoint is unreachable or times out, instead of failing before local credentials are cleared.
