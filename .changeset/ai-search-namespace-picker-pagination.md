---
"wrangler": patch
---

List every AI Search namespace in the `wrangler ai-search create` namespace picker

When `wrangler ai-search create` is run interactively without `--namespace`, the namespace picker previously only showed the first page of namespaces returned by the API (20 by default), so namespaces beyond that could not be selected. The picker now follows pagination until all namespaces on the account have been fetched.
