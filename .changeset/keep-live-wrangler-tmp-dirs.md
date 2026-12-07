---
"@cloudflare/workers-utils": patch
---

Stop the startup sweep of `.wrangler/tmp` from deleting the directory of a running session

Wrangler removes stale directories from `.wrangler/tmp` when it starts, judging staleness by modification time. A directory's modification time does not change while files inside it are rewritten, so a `wrangler dev` session that had been running for more than a day could have its bundle directory deleted by another Wrangler command in the same project. Directories are now named with the ID of the process that created them, and the sweep skips any directory whose process is still running.
