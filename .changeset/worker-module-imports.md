---
"@cloudflare/config": minor
"@cloudflare/vite-plugin": minor
---

Generate a `.cloudflare/types/workers.js` module typed with the Worker's own env

The Vite plugin now writes `.cloudflare/types/workers.js` and its `.d.ts`, which re-export `env`, `WorkerEntrypoint` and `DurableObject` from `cloudflare:workers` typed with the Worker's own env instead of the global `Env`. Map it in your Worker's `package.json`, under any `#` name, so that each Worker in a monorepo keeps its own types, even when another Worker's project type-checks its code through a Worker binding:

```json
{ "imports": { "#cloudflare-types/workers": "./.cloudflare/types/workers.js" } }
```
