---
"wrangler": patch
---

Fix `wrangler pages download config` writing an invalid `placement` when the API returns an empty one

Previously, if a Pages project's deployment configuration had an empty `placement` object, the generated Wrangler configuration file would contain a `placement` section with no `mode`, which Wrangler then rejected when reading the file. An empty `placement` is now treated the same as no placement.
