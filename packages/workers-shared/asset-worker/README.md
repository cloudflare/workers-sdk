# `asset-worker`

The Asset Worker is a [Cloudflare Worker](https://developers.cloudflare.com/workers/) that is responsible of serving static assets. It is deployed in production and is also used in local `wrangler dev`.

`cloudflare.config.ts` defines production, staging, and FedRAMP modes for `cf`. The Wrangler configuration is used by the test setup and config-copy script.

Run `pnpm build --filter @cloudflare/vite-plugin` from the repository root before running the Workers Shared deployment scripts locally. Vite builds the Worker and source maps together, and `cf` deploys that build.
