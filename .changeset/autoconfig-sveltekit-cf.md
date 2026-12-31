---
"@cloudflare/autoconfig": minor
---

Support SvelteKit with the `cf` CLI

Autoconfig now sets up SvelteKit 3.4.0 and later for `cf`. It runs `sv add` to switch the project to version 10 of `@sveltejs/adapter-cloudflare`, which builds the app with `cloudflare.config.ts`.
