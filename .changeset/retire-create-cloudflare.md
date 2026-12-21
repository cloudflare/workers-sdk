---
"create-cloudflare": major
---

Retire the Create Cloudflare scaffolding CLI

The `create-cloudflare` executable now prints a migration notice and exits without creating a project. Use `cf init my-worker` to create a standalone Worker, or follow the [Workers framework guides](https://developers.cloudflare.com/workers/framework-guides/) for framework-based apps.

To import a deployed Worker, run `cf init --from-worker <worker>`.
