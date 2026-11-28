# Container-backed Durable Objects

The enabled project tests scheduler-backed default images and Durable Object-managed named images through the real `ctx.container` runtime interface. The plugin builds both images from `cloudflare.config.ts` before the project's tests run.

The disabled project loads the same `cloudflare.config.ts` but sets the `containers` pool option to `false`, so Worker tests that do not use Containers remain Docker-independent.
