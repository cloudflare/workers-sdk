---
"wrangler": patch
---

Require `--force` for `wrangler pages deployment delete` in non-interactive mode

Previously, non-interactive runs could exit successfully without deleting the deployment. Wrangler now reports an error when `--force` is missing. Pass `--force` in scripts that should proceed with the deletion without prompting.
