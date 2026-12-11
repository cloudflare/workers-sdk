---
"@cloudflare/config": patch
---

Clear Worker cron schedules when `worker.triggers` is explicitly empty

Deploying with `worker.triggers: []` in Cloudflare config now clears the Worker's cron schedules. Omitting the trigger list preserves the deployed schedules.
