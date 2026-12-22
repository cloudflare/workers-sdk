---
"@cloudflare/autoconfig": patch
---

Mention uncommitted Git changes before migrating a Wrangler config

On cf, when setup migrates a project's Wrangler config, its setup question now says when the Git worktree has uncommitted changes, or setup logs that as a warning when there's nobody to ask.
