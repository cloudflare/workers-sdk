# `router-worker`

The Router Worker is a [Cloudflare Worker](https://developers.cloudflare.com/workers/) that is responsible for routing between a user Worker and static assets in a Workers + Assets project.

`cloudflare.config.ts` defines production, staging, and FedRAMP modes for `cf`. The Wrangler configuration is used by the test setup.

Run `pnpm build --filter @cloudflare/vite-plugin` from the repository root before running the Workers Shared deployment scripts locally. Vite builds the Worker and source maps together, and `cf` deploys that build.
