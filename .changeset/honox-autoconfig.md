---
"@cloudflare/autoconfig": minor
---

Set up HonoX projects for cf

Previously, autoconfig refused every HonoX project on cf. It now sets them up to build their Worker with the Cloudflare Vite plugin. HonoX keeps building the app's client files, in its own `vite build --mode client` step, and the Worker serves them as its assets.

The project's own `build` script, which runs both steps, is the command that builds it. The Vite config of the project is updated to keep HonoX's own dev server out of the Cloudflare plugin's way, and to leave the Cloudflare plugin out of the client build. A project without a Vite config, or one that doesn't export an inline `defineConfig()` call, is refused with a message. The Wrangler target is unchanged.
