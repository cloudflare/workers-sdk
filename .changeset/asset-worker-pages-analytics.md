---
"@cloudflare/workers-shared": minor
---

Add the Web Analytics script to pages served in the asset Worker's `pages` mode

Pages adds this script to HTML assets when Web Analytics is on for a project. The asset Worker now does the same when the deployment's metadata has an analytics token.
