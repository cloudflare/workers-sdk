---
"wrangler": patch
---

Improve network error handling during login, temporary account creation, and logout

- Show clearer network and timeout errors (while preserving corporate proxy certificate and DNS guidance) when device authorization or temporary account provisioning cannot reach Cloudflare.
- Allow `wrangler logout` to remove local credentials with a warning when the remote token revocation endpoint is unreachable or times out, instead of failing before local credentials are cleared.
