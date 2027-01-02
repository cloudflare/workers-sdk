---
"@cloudflare/test-server": patch
---

Use the connection string of a Hyperdrive binding in `envOverrides`, even when `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<NAME>` is set

A Hyperdrive binding that a test passes in `envOverrides` with its own `dev.connectionString` now connects there, rather than to the connection string that `.env` or the process environment sets for local development.
