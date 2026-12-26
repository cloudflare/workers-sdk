---
"@cloudflare/config": minor
"@cloudflare/vite-plugin": minor
---

Generate a `.cloudflare/types/workers.js` module typed for the Worker

The Vite plugin now writes `.cloudflare/types/workers.js` and its `.d.ts`, which re-export `cloudflare:workers` with `env`, `exports`, `WorkerEntrypoint`, `DurableObject` and `WorkflowEntrypoint` typed for the Worker instead of from the global `Env` and `Cloudflare.GlobalProps`. It also exports the Worker's `Env` type. Map it in your Worker's `package.json`, under any `#` name, so that each Worker in a monorepo keeps its own types, even when another Worker's project type-checks its code through a Worker binding:

```json
{ "imports": { "#cloudflare-types/workers": "./.cloudflare/types/workers.js" } }
```
