---
"@cloudflare/autoconfig": patch
"wrangler": patch
"create-cloudflare": patch
---

Fix SvelteKit setup with the latest Cloudflare adapter

Generate SvelteKit projects with the `cf` CLI and the latest Cloudflare adapter in C3, including experimental mode. Use the project's Cloudflare configuration to select its CLI, matching other frameworks that already generate `cf` projects.

Keep direct `wrangler setup` compatible with SvelteKit 2 and 3 by using the current Svelte CLI options and installing the appropriate Wrangler-compatible adapter major.
