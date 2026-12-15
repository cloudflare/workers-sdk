---
"@cloudflare/autoconfig": patch
---

Resolve workspace Vite tooling for nested Workers without their own `package.json`

When a Cloudflare Worker (such as `packages/api/src/register/` with `cloudflare.config.ts` and `vite.config.ts`) lives inside an enclosing workspace package (`packages/api/package.json`) without having its own `package.json`, `detectEnclosingWorkspace` now validates workspace membership via the nearest containing package directory while keeping framework discovery and command execution rooted at the Worker directory.
