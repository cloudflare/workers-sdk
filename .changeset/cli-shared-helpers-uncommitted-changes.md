---
"@cloudflare/cli-shared-helpers": minor
---

Add `getUncommittedChanges()` to list the uncommitted changes in a Git worktree

Callers that change a project's files can name the uncommitted changes before they start, as a warning rather than a refusal. It returns `undefined` outside Git, or when Git can't report its status.
