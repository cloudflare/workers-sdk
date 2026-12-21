---
"wrangler": minor
---

Update `wrangler init` guidance following Create Cloudflare's retirement

For new projects, `wrangler init` now shows setup instructions instead of scaffolding a project. Run `cf init my-worker` to create a standalone Worker, or follow the [Workers framework guides](https://developers.cloudflare.com/workers/framework-guides/) for framework-based apps.

To import an existing Worker from the dashboard, continue to use `wrangler init --from-dash <worker>`. Wrangler runs `create-cloudflare@^2` for this command so dashboard imports keep working after Create Cloudflare v3 is released.
