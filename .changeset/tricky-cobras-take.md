---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Support Vite+ `lazyPlugins` in Wrangler setup and deploy

Vite+ defers plugin creation with a `lazyPlugins` callback. Wrangler setup and deploy now handle the array that callback returns in the exported Vite config the same way as a plain `plugins` array.
