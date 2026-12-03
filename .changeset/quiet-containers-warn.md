---
"wrangler": minor
"@cloudflare/deploy-helpers": minor
---

Warn when deploying Containers with the deprecated default scheduling policy

Deploying a Worker or uploading a new version now displays a nonblocking deprecation warning for Container applications configured with the `default` scheduling policy, including when the policy is omitted. The warning identifies affected applications and links to migration instructions for Durable Object scheduling. Existing applications require code changes and a replacement application; changing the policy setting alone does not migrate them.
