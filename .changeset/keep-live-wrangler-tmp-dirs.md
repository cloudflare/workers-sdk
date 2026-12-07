---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Stop the startup sweep from deleting temp directories that a running session still uses

Wrangler removes `.wrangler/tmp` entries older than 24 hours when a new command starts. A long-running `wrangler dev` session can keep its bundle directory unchanged for longer than that, so another wrangler command could delete the files that session is serving. Temp directories are now named with their owning process ID, and the sweep skips any directory whose owner is still running.
