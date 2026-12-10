---
"miniflare": patch
---

Support nested RPC namespaces on remote bindings

Remote bindings now forward nested RPC calls such as `env.AI_SEARCH.items.list()` and `env.AI_SEARCH.jobs.create()`, both from Workers in local dev and from `getPlatformProxy()`. Before this fix, those calls failed with `The RPC receiver does not implement the method "list"` or `items.list is not a function`.
