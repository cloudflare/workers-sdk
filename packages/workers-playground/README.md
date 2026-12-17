# Workers Playground landing page

This static-assets Worker serves the replacement for the browser editor at
[`workers.cloudflare.com/playground`](https://workers.cloudflare.com/playground).
It uses the Cloudflare Vite plugin and `cloudflare.config.ts`.

## Develop locally

After installing the workspace dependencies and building the Vite plugin, run
the package's pinned Cloudflare CLI from `packages/workers-playground`.

```sh
pnpm exec cf dev
```

Open `/playground` on the local server. The page and its copy button work
without the Playground preview Worker or any Cloudflare credentials.

## Build

Run `pnpm build -F @cloudflare/workers-playground` from the workspace root.
The Vite plugin writes Worker Build Output to `.cloudflare/output` in this
package.
