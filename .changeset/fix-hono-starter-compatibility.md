---
"create-cloudflare": patch
---

Fix scaffolding Hono Workers projects with the latest starter

Use create-hono's cf and Vite configuration, including its pnpm build approvals, instead of copying a Wrangler configuration over the generated project. Configure type generation and production previews for the new starter. Keep the hidden Pages template on the last create-hono release that supports it.
