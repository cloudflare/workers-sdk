---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Fix the startup sweep keeping stale temp directories when their owner's process ID was reused

The sweep skipped any `.wrangler/tmp` entry whose recorded owner process was still running. After a wrangler session crashed, its process ID could be reused by an unrelated process, which kept the orphaned directory until that process exited. A running wrangler session now refreshes its owner file hourly, and the sweep only treats an owner as live when its process is running and the owner file was refreshed within the last 24 hours.
