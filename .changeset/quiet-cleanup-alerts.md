---
"@cloudflare/devprod-status-bot": patch
---

Notify ANT: Alerts when the E2E Project Cleanup job fails, times out, or is cancelled

The status bot links to the GitHub Actions job logs. GitHub Actions can report a timeout as a cancellation, so cancellation alerts flag a possible timeout without assuming one.
