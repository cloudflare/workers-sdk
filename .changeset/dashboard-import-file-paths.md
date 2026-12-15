---
"wrangler": patch
"create-cloudflare": patch
---

Match dashboard-import bindings to the files downloaded with the Worker

`wrangler init --from-dash` now generates local binding paths from matching downloaded files. If a binding's file is unavailable, Wrangler reports what to add manually rather than writing a reference to a file it didn't download.
