---
"create-cloudflare": patch
---

Fix scaffolding Hono projects for Pages and Workers

Use the compatible create-hono template release for C3's Wrangler-based starters. The newer template release removed Pages support and switched Workers to cf and Vite, which are incompatible with C3's existing Hono configuration.
