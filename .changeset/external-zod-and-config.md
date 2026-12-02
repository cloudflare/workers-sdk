---
"miniflare": patch
"wrangler": patch
---

Add `@cloudflare/config` and `zod` as dependencies of Wrangler and Miniflare

Wrangler and Miniflare previously included their own copies of these packages. They now use installed copies, which other Cloudflare packages in your project, such as `@cloudflare/vite-plugin`, can share when the versions match.

This also fixes Miniflare's TypeScript types, which refer to both packages but previously didn't install them.
