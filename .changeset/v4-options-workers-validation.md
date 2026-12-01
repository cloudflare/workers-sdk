---
"miniflare": patch
---

Throw validation errors for invalid options inside `workers` when converting Miniflare v4 options

When a worker inside `workers` failed validation, such as a Hyperdrive connection string without a password, `convertV4MiniflareOptions()` silently ignored `workers` and treated the top-level options as an empty worker. This made `getPlatformProxy()` return an empty `env` with no error. The validation error is now thrown, as in Miniflare v4.
