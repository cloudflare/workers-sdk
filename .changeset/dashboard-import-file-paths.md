---
"wrangler": patch
---

Match dashboard import bindings to the files downloaded with the Worker.

Wrangler's direct dashboard import now generates local binding paths from matching downloaded files. If a binding's file is unavailable, Wrangler reports what to add manually rather than writing a reference to a file it didn't download. Imports preserve existing files and require a new `src` directory and no existing Wrangler config.
