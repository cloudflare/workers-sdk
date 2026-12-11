---
"@cloudflare/config": patch
---

Fix Worker code collapsing to `any` when its exported types depend on the inferred `Env`

Checking a `defineConfig()` input read the type of every export of the Worker's `entrypoint` module. When those types depended on the `Env` inferred from the same config, for example `new Hono<{ Bindings: Env }>().get("/", (c) => c.text(c.env.MESSAGE))`, TypeScript reported a circular reference and typed the app, the config, and `Env` as `any`. Open records that accept any value, such as `entrypoint`, are no longer checked entry by entry.
