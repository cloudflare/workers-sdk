---
"wrangler": patch
---

Stop `wrangler rollback` from automatically forcing rollback when secrets have changed in non-interactive mode

Previously, when `wrangler rollback` encountered API error 10220 (secrets changed since the target version was deployed), the confirmation prompt defaulted to `yes` in both interactive and non-interactive contexts. In CI or other non-interactive environments without `--yes` / `-y`, Wrangler would automatically retry with `?force=true` and restore older secret values without explicit confirmation.

When secrets have changed since the target version (API error 10220), `wrangler rollback` now fails with a non-zero exit code in non-interactive mode unless `--yes` (`-y`) is explicitly passed, defaults the interactive confirmation prompt to `no`, and clearly warns that rolling back will restore the previous values of changed secrets. Rollbacks where no secrets have changed continue to work as before.
