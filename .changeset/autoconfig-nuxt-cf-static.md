---
"@cloudflare/autoconfig": minor
---

Deploy Nuxt apps that set `ssr: false` on cf as static sites

On cf, a Nuxt app whose config sets `ssr: false`, and that has no `server/` routes, middleware or plugins, is now built with `nuxt generate` and deployed from `.output/public` as a single-page app, instead of being set up with Nuxt's Vite server builder and the Cloudflare Vite plugin. Its Nuxt config and tsconfig.json are left unchanged, and a Wrangler `main` that points at Nitro's server build is dropped. An app whose Wrangler `main` is a Worker of its own keeps the Vite setup.
