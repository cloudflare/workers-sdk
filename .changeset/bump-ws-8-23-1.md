---
"miniflare": patch
"wrangler": patch
"@cloudflare/containers-shared": patch
"@cloudflare/vite-plugin": patch
"@cloudflare/deploy-helpers": patch
---

Bump `ws` from 8.21.0 to 8.23.1 to address GHSA-37g9-w4hg-h9qr

[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) (high severity) reports a memory-exhaustion DoS in `ws@>=8.0.0 <8.23.0`: a malicious peer can flood the other side with ping frames while not reading, forcing it to buffer the automatic pong replies until the process runs out of memory. The fix shipped in [ws@8.23.0](https://github.com/websockets/ws/releases/tag/8.23.0) (commit `ace7248f`, which also adds the `maxPendingAutoPongs` option); this bumps the workspace catalog entry to the latest patch release, 8.23.1, so that `miniflare`, `wrangler`, `@cloudflare/vite-plugin` and `@cloudflare/deploy-helpers` all pick up the patched version. Because `miniflare` pins `ws` exactly, downstream projects cannot clear the `npm audit` finding with a lockfile update alone.
