---
"create-cloudflare": patch
---

Fix Next.js (vinext) project creation when the upstream generator requests the unpublished `@cloudflare/vite-plugin@beta` tag

C3 now uses the stable Vite plugin 2.x release for generated vinext projects. This allows dependency installation to complete while the upstream generator still references the removed beta tag.
