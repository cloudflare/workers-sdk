---
"@cloudflare/vite-plugin": minor
---

Add a `containers` option to run `vite dev` and `vite preview` without Docker

Projects with Containers in `cloudflare.config.ts` needed Docker to run locally. Turn off all local Containers with:

```ts
cloudflare({ containers: false });
```

Durable Objects that use a Container still run, but `ctx.container` is `undefined`. `vite build` is unaffected, including pages it prerenders.
