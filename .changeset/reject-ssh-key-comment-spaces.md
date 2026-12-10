---
"@cloudflare/workers-utils": patch
---

Reject container SSH public keys whose comment contains a space during config validation

An `authorized_keys` or `trusted_user_ca_keys` entry with a space in the `public_key` comment, such as the key `ssh-keygen -t ed25519 -C "my laptop"` produces, passed config validation and then failed `wrangler deploy` with an API error that did not say which field was wrong. Wrangler now reports a config error naming the `public_key` field before deploying.
