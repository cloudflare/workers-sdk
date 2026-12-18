---
"wrangler": minor
---

Require `--force` (`-y`) for `wrangler secret delete` in non-interactive mode

Previously, `wrangler secret delete` defaulted its confirmation prompt to `yes` in both interactive and non-interactive contexts, allowing CI pipelines or AI agents to permanently delete production secrets without explicit confirmation.

`wrangler secret delete` now supports `--force` (`-y`) to skip confirmation, defaults the interactive confirmation prompt to `no`, and fails with a non-zero exit code in non-interactive mode unless `--force` (`-y`) is explicitly passed.
