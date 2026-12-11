---
"@cloudflare/vitest-plugin": minor
---

Add a `containers` option to run tests without Docker

Projects with Containers in `cloudflare.config.ts` needed Docker to run their tests. Turn off all local Containers with:

```ts
cloudflareTest({ config: true, containers: false });
```

Durable Objects that use a Container still run, but `ctx.container` is `undefined`. Projects that use a Wrangler configuration file keep using `dev.enable_containers`.
