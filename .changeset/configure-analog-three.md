---
"@cloudflare/autoconfig": minor
"create-cloudflare": patch
"wrangler": minor
---

Support Analog 3 in `wrangler setup`

Configure Analog’s standalone Nitro Vite plugin for Cloudflare Workers. Both `wrangler setup` and `create-cloudflare` configure the Minimal starter as a static site. Analog 2 projects continue to use the Nitro options on the Analog Vite plugin. Projects using native Nitro 3 (`nitro/vite`) should use Nitro’s generated Wrangler configuration instead.
