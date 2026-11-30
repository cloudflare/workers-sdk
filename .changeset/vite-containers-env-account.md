---
"@cloudflare/vite-plugin": patch
"@cloudflare/test-server": patch
"@cloudflare/containers-shared": patch
---

Prefer `CLOUDFLARE_ACCOUNT_ID` to the configured `accountId` for Cloudflare-managed registry images in the Vite plugin and `@cloudflare/test-server`

When pulling Container images from the Cloudflare-managed registry, `vite dev`, `vite preview` and `@cloudflare/test-server` used the `accountId` in `cloudflare.config.ts` even when `CLOUDFLARE_ACCOUNT_ID` was set to a different account. `CLOUDFLARE_ACCOUNT_ID` now takes precedence, as it does for remote bindings and tunnels.
