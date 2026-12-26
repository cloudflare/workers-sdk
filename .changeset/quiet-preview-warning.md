---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Warn when `wrangler versions upload` gets no preview URL while Preview URLs are enabled

Until now `wrangler versions upload` printed nothing when a version came back without a preview URL, so a Worker with Preview URLs enabled in its configuration looked like it had them when it didn't. It now warns in two cases. When no Version URL was generated, the warning links the documented limitations and Workers Previews. When the Worker has Preview URLs disabled, the warning says to run `wrangler triggers deploy` or `wrangler deploy`, since `versions upload` doesn't apply that setting.
