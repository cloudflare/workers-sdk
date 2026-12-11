---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Treat all browser-launch errors in `openInBrowser` as non-fatal

Previously, `openInBrowser` only fell back to printing the URL when `open()` rejected with `ENOENT`, re-throwing other spawn errors such as `ENOTDIR` (for example, when `PATH` ends with a non-directory entry on a headless system without `xdg-open`) or `EPERM`. This aborted interactive OAuth login flows even though the verification URL had already been printed.

`openInBrowser` now catches all errors thrown or rejected by `open()`, logs the fallback warning with the URL to visit manually, and lets the calling flow continue.
