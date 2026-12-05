---
"wrangler": patch
---

Show the correct scheduled-event test route in `wrangler dev --help` for each development mode

Local development help now points to `/cdn-cgi/local/scheduled`. The old `/__scheduled` route can return your single-page app's HTML without running your scheduled handler. With `--remote`, the help continues to point to `/__scheduled`, which is handled by the remote development middleware.
