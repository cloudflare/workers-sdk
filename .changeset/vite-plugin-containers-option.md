---
"@cloudflare/vite-plugin": minor
---

Add a `containers` option to run `vite dev` and `vite preview` without Docker

Projects with Container-backed Durable Objects in `cloudflare.config.ts` needed Docker to run locally. Turn local Containers off with:

```ts
cloudflare({ containers: false });
```

Those Durable Objects still run, but without their Containers, so `ctx.container` is `undefined`. `vite build` is unaffected, including pages it prerenders.
