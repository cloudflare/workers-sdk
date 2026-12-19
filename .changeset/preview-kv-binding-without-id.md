---
"wrangler": patch
---

Reject Preview KV, D1 and R2 bindings that name no resource before creating a Preview

A `previews.kv_namespaces` entry without an `id` (and likewise a D1 binding without `database_id` or an R2 binding without `bucket_name`) passed config validation, because `wrangler deploy` can provision these resources. `wrangler preview` does not, so it sent the binding with no resource and the API rejected the deployment, for KV with "binding SESSION of type kv_namespace must have a namespace_id specified [code: 10021]". `wrangler preview` now stops before anything is created or uploaded, and names each binding and the field it needs.
