---
"wrangler": patch
---

Accept `token` alongside legacy `plaintext` in `wrangler artifacts repos issue-token`

The Artifacts token creation API now returns the secret Git token under `token` (matching `repos create`) in addition to the deprecated `plaintext` field. `wrangler artifacts repos issue-token` now reads `token ?? plaintext` and displays the issued secret under the consistent `token` label in human-readable output while preserving raw API JSON output under `--json`.
