---
"wrangler": patch
---

Require `--force` for `wrangler pages deployment delete` in non-interactive mode

Without `--force`, the command now exits with an error so scripts can detect that the deployment was not deleted. Pass `--force` to confirm deletion when Wrangler cannot prompt.
