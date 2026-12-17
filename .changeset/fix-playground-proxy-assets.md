---
"@cloudflare/playground-preview-worker": patch
---

Fix missing styles, scripts, and images on the public Workers Playground

Restore the path prefix stripped by the public proxy so that the Worker can serve the assets referenced by the landing page.
