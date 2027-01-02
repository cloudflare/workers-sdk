---
"@cloudflare/workers-shared": minor
---

Keep serving recently removed assets in the asset Worker's `pages` mode

Clients that loaded a page before a deployment can request assets that the deployment removed. As Pages does, the asset Worker now remembers for a week which asset a URL served, and serves that asset when the URL is missing from the current deployment.
