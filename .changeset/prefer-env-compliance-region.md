---
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/test-server": patch
"@cloudflare/containers-shared": patch
"wrangler": patch
---

Prefer `CLOUDFLARE_COMPLIANCE_REGION` to the configured `complianceRegion` in the Cloudflare Vite and Vitest plugins, `@cloudflare/test-server` and `cf dev`

When `CLOUDFLARE_COMPLIANCE_REGION` and the `complianceRegion` in `cloudflare.config.ts` differed, remote bindings, tunnels and Containers failed with an error saying the region was set to different values. Other `cf` commands use the environment variable. It now takes precedence there too, including when `vite preview` or `@cloudflare/test-server` runs a build that recorded a different region.

In the Vite and Vitest plugins and `@cloudflare/test-server`, remote bindings sessions now also authenticate in that region. In the Vite plugin, they also restart when it changes.

`wrangler` commands, and Vitest plugin projects that use a Wrangler configuration file, are unchanged: they still report an error when the regions differ.
