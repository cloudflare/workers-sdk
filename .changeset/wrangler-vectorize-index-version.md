---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": patch
---

Generate the right types for Vectorize V2 bindings

`wrangler vectorize create` now includes `index_version: "v2"` in the binding it writes or prints for a new V2 index. You can add the same field to an existing V2 binding and run `wrangler types` to get `Vectorize` instead of `VectorizeIndex`.

Use `index_version: "v1"` for a legacy index. Unversioned bindings keep their existing `VectorizeIndex` type. This setting does not change which index your Worker connects to.
