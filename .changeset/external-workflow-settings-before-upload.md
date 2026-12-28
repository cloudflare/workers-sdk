---
"wrangler": patch
"@cloudflare/deploy-helpers": patch
---

Refuse settings on a binding to another Worker's Workflow before uploading the Worker

`wrangler deploy` refuses `limits`, `concurrency`, `schedules`, `default_retention`, `jurisdiction` and `type` on a `workflows` binding whose `script_name` names another Worker, because only the Worker that defines a Workflow deploys its settings. It used to refuse them only after uploading and activating the new Worker version, so the deploy failed with the new code already live. They are now refused before anything is uploaded. `wrangler deploy --dry-run` now refuses them too; it used to pass.

Deploys with `--dispatch-namespace` still ignore the older settings on these bindings, as before.
