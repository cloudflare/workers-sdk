---
"miniflare": patch
---

Add a local explorer endpoint for reading KV key metadata

The local explorer now implements `GET /storage/kv/namespaces/{namespace_id}/metadata/{key_name}`, so commands like `cf kv metadata get --local` return the metadata stored locally instead of failing with `404 Not Found`. The endpoint reads metadata without fetching the key's value, returns `null` when the key has no metadata, and reports a missing key as KV error `10009`.
