---
"wrangler": patch
---

fix: keep the query string and fragment of an absolute `_redirects` target in the path

A target such as `https://example.com?utm=1` was parsed with the query string as part of the host, so the
redirect went out as `https://example.com?utm=1/`. The host now stops at the first `/`, `?` or `#`, and the
target keeps its query and fragment where they belong.
