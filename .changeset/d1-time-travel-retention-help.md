---
"wrangler": patch
---

Show the plan-specific Time Travel retention window in `wrangler d1 time-travel restore --help`

Previously, the `--timestamp` description said every database keeps 30 days of history, but databases on Workers Free only keep 7 days. The help text now lists the window for each plan. The error for a timestamp older than 30 days now lists both windows too.
