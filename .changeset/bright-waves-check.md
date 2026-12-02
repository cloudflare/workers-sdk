---
"miniflare": patch
---

Stop swallowing worker validation errors in `getPlatformProxy` and `convertV4MiniflareOptions`

Invalid options inside an explicit worker array, such as a Hyperdrive connection string without a password, now fail validation instead of being interpreted as an empty single-worker configuration.
