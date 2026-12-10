---
"@cloudflare/vitest-plugin": minor
---

Add a `containers` option to run tests without Docker

Projects with Container-backed Durable Objects in `cloudflare.config.ts` needed Docker to run their tests. Turn local Containers off with:

```ts
cloudflareTest({ config: true, containers: false });
```

Those Durable Objects still run, but without their Containers, so `ctx.container` is `undefined`. Projects that use a Wrangler configuration file keep using `dev.enable_containers`.
