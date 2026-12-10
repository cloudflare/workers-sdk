---
"@cloudflare/autoconfig": minor
---

Support SvelteKit with the `cf` CLI

Autoconfig now sets up SvelteKit 3.4.0 and later for `cf`. It installs version 10 of `@sveltejs/adapter-cloudflare`, which builds the app with `cloudflare.config.ts`, and points the adapter import in the Vite config at it.
