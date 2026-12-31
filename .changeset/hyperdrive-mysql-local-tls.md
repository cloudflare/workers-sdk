---
"miniflare": patch
---

Fix local Hyperdrive connections to MySQL over TLS

Setting `ssl-mode` to `required`, `preferred`, `verify_ca` or `verify_identity` in a MySQL `localConnectionString` made every connection to a TLS-enabled server fail, usually with "Bad handshake". Workers can now log in over TLS, including to accounts using `caching_sha2_password`, the default since MySQL 8.0.

With `ssl-mode=preferred`, local development still falls back to an unencrypted connection when the server doesn't offer TLS, but a failed TLS handshake is now an error.
