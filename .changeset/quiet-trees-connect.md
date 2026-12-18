---
"wrangler": patch
---

Load Hyperdrive local connection strings from `.env` when running `cf dev` with Wrangler.

The Wrangler delegate now reads `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING_NAME>` before validating bindings, even when Worker secrets come from `.dev.vars`. Values supplied by the shell still take precedence.
