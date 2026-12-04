---
"@cloudflare/autoconfig": minor
---

Support Nuxt with the `cf` CLI

Autoconfig now sets up Nuxt projects for `cf` with Nuxt's Vite server builder and the Cloudflare Vite plugin. That builder is experimental and doesn't support Nuxt's server routes, middleware or plugins, so autoconfig stops with an error when a project has any of the `server/api/`, `server/routes/`, `server/middleware/` or `server/plugins/` folders.
