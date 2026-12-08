---
"create-cloudflare": patch
---

Fix scaffolding Hono Workers projects with the latest starter

New Hono Workers projects use `cf dev`, `cf build`, and `cf deploy`. The `cf-typegen` script runs `cf workers types`, and the `preview` script builds the project before starting Vite's production preview. Report unsupported Node.js versions before creating the project. Keep the hidden Pages template on the last create-hono release that supports it.
