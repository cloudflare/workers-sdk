---
"wrangler": patch
---

Point `wrangler dev --test-scheduled` help to `/cdn-cgi/local/scheduled`

The old help pointed to `/__scheduled`, which can return your single-page app's HTML without running your scheduled handler.
