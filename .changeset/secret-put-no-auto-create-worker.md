---
"wrangler": patch
---

Stop `wrangler secret put` and `wrangler secret bulk` from automatically creating a new Worker in non-interactive mode

Previously, when `wrangler secret put` or `wrangler secret bulk` targeted a Worker that did not exist (for example, due to a typo in `--name` or a missing `--env`), Wrangler defaulted its confirmation prompt to `yes` and silently created a brand-new empty Worker in non-interactive contexts.

In non-interactive mode, both commands now fail with an error when the target Worker does not exist and direct users to deploy the Worker first with `wrangler deploy` (or `wrangler deploy --secrets-file <path>`). In interactive mode, the confirmation prompt now defaults to `no`.
