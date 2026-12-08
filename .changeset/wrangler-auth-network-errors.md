---
"wrangler": patch
---

Improve network error handling during auth refresh, login, temporary account creation, and logout

- Show the underlying auth-server reachability error in `wrangler auth token`, remote bindings sessions, and commands that refresh expired credentials instead of falsely reporting `"Not logged in"` or dropping error details when `dash.cloudflare.com` cannot be reached.
- Surface corporate proxy certificate warnings, Cloudflare DNS guidance, and timeout details (including the failing auth endpoint and deadline) consistently for auth and API failures while preserving outer command-specific error messages and avoiding blaming Cloudflare when a configured proxy hostname fails DNS lookup or connect timeout.
- Fail fast with a 30-second timeout instead of hanging indefinitely on stalled auth or temporary preview account requests.
- Allow `wrangler logout` to remove local credentials and exit with a warning when remote token revocation is unreachable, times out after 10 seconds, or fails with an HTTP error.
