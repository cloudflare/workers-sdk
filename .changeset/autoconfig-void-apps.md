---
"@cloudflare/autoconfig": minor
"wrangler": minor
---

Detect Void apps and deploy them with `void deploy`

Autoconfig now recognises [Void](https://void.cloud) apps: projects that depend on `void` and have a `void.config.ts`, a legacy `void.json`, or `voidPlugin()` in their Vite, Astro or Nuxt config. Void builds, provisions and deploys its apps itself, so autoconfig reports `npx void deploy --platform cloudflare` (using the project's package manager) as the deploy command. It sets no build or version command, writes no Wrangler configuration and installs no packages. Void takes precedence over Vite and over the frameworks it wraps, such as Nuxt, Astro and SvelteKit.

`wrangler deploy` and `wrangler versions upload` now stop with an error that explains what to run instead when used in a Void app without a Wrangler configuration file (or a redirect to one), `--config`, a script or `--assets`. `wrangler setup` tells you to deploy with `void deploy`.
