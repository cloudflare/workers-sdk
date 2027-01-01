# `@cloudflare/vite-plugin`

The Cloudflare Vite plugin enables a full-featured integration between [Vite](https://vite.dev/) and the [Workers runtime](https://developers.cloudflare.com/workers/runtime-apis/).
Your Worker code runs inside [workerd](https://github.com/cloudflare/workerd), matching the production behavior as closely as possible and providing confidence as you develop and deploy your applications.

```ts
// vite.config.ts

import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [cloudflare()],
});
```

## Documentation

Full documentation can be found [here](https://developers.cloudflare.com/workers/vite-plugin/).

## Local Explorer allowed hosts

Local Explorer trusts loopback hostnames, including `*.localhost`, and configured Worker route and upstream hostnames. It does not inherit Vite's `allowedHosts` by default.

To also trust Vite's resolved `server.allowedHosts` (or `preview.allowedHosts` during preview), set the experimental environment variable `X_LOCAL_EXPLORER_USE_VITE_ALLOWED_HOSTS=true`. It defaults to `false`.

```sh
X_LOCAL_EXPLORER_USE_VITE_ALLOWED_HOSTS=true pnpm exec vite
```

This extends the Host and Origin allowlist for all `/cdn-cgi/` endpoints, including Local Explorer APIs. Enable it only when every hostname in Vite's allowed list should have access to those APIs. Exact hostnames and suffix entries such as `.example.com` are supported, including tunnel hostnames added by the plugin. Setting Vite's `allowedHosts: true` keeps Miniflare's default allowlist, even with this opt-in enabled.

## Custom configuration path and build output root

Use `configPath` and `buildOutputRoot` to run multiple targets or parallel builds from one Vite project root without colliding on `cloudflare.config.ts` or `.cloudflare/output/`:

```ts
// vite.config.ts

import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [
    cloudflare({
      configPath: process.env.CLOUDFLARE_CONFIG_PATH,
      buildOutputRoot: process.env.CLOUDFLARE_BUILD_OUTPUT_ROOT,
      types: { generate: false },
    }),
  ],
});
```

Only `.cloudflare/output/` moves to `buildOutputRoot`. Relative paths inside the loaded configuration (such as `worker.entrypoint` and container `dockerfile` or `buildContext` paths) still resolve against Vite's `root`. Set `types: { generate: false }` when parallel or read-only-root builds share Vite's `root`, because generated types (`.cloudflare/types/index.d.ts`) stay under `root`.

### Previewing and deploying a custom `buildOutputRoot`

`vite preview` reads `buildOutputRoot` from your Vite plugin configuration, so it automatically serves the build from `<buildOutputRoot>/.cloudflare/output/`.

`cf deploy --prebuilt` does not read `vite.config.ts`. It looks for `.cloudflare/output/` relative to its current working directory. Running `cf deploy --prebuilt` from the original project root can miss the custom build output or deploy stale output left in `<root>/.cloudflare/output/` by an earlier build.

In CI, build into a dedicated artifact root and run `cf deploy --prebuilt` from that directory:

```sh
# Build into a target-specific artifact root
CLOUDFLARE_CONFIG_PATH=configs/api.config.ts \
CLOUDFLARE_BUILD_OUTPUT_ROOT=artifacts/api \
  vite build

# Deploy from the artifact root so cf reads artifacts/api/.cloudflare/output/
(cd artifacts/api && cf deploy --prebuilt)
```

## Features

- Uses the Vite [Environment API](https://vite.dev/guide/api-environment) to integrate Vite with the Workers runtime
- Provides direct access to [Workers runtime APIs](https://developers.cloudflare.com/workers/runtime-apis/) and [bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/)
- Builds your front-end assets for deployment to Cloudflare, enabling you to build static sites, SPAs, and full-stack applications
- Official support for [TanStack Start](https://tanstack.com/start/) and [React Router v8](https://reactrouter.com/) with server-side rendering
- Leverages Vite's hot module replacement for consistently fast updates
- Supports `vite preview` for previewing your build output in the Workers runtime prior to deployment

## Use cases

- [TanStack Start](https://tanstack.com/start/)
- [React Router v8](https://reactrouter.com/)
- Support for more full-stack frameworks is coming soon
- Static sites, such as single-page applications, with or without an integrated backend API
- Standalone Workers
- Multi-Worker applications
