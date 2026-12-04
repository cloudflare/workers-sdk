---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Fix first deploys of a Worker to a dispatch namespace failing with `This Worker does not exist on your account. [code: 10007]`

Before uploading to a dispatch namespace, Wrangler checks whether the Worker already exists. The Cloudflare API now reports a missing Worker in a dispatch namespace with code `10007`, which Wrangler treated as a failure instead of a new Worker. Deploying a new Worker with `wrangler deploy --dispatch-namespace` works again.
