---
"wrangler": minor
"@cloudflare/containers-shared": minor
"@cloudflare/workers-utils": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
---

Add support for jurisdictional Cloudflare container registries

Cloudflare Containers now supports the jurisdictional managed registries `us.registry.cloudflare.com` and `eu.registry.cloudflare.com` alongside `registry.cloudflare.com`:

- Configure a jurisdictional registry for your account with `wrangler containers registries configure <DOMAIN>` (for example, `wrangler containers registries configure us.registry.cloudflare.com`).
- Generate temporary registry credentials with `wrangler containers registries credentials <DOMAIN> --push --pull`.
- Reference, pull, push, and deploy images hosted in `us.registry.cloudflare.com` and `eu.registry.cloudflare.com` in both standard and Durable Object-managed container configurations.
