---
"miniflare": minor
---

Add KV key metadata support to the local explorer API

The local explorer now implements `GET /storage/kv/namespaces/{namespace_id}/metadata/{key_name}`, returning the metadata stored with a key without fetching its value. This matches the Cloudflare API and enables commands such as `cf kv metadata get --local` to work against local persisted KV state.
