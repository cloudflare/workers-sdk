---
"wrangler": patch
---

fix(wrangler): list every namespace in the `ai-search create` picker

The interactive namespace picker in `wrangler ai-search create` only offered the
first page of the account's namespaces (20 by default), so namespaces past that
page could not be selected. The picker now pages through the namespaces endpoint
and offers them all.
