# `@cloudflare/platform-proxy`

Emulates the bindings declared in a project's `cloudflare.config.ts` from Node.js, for code that runs outside the Workers runtime during local development, such as a framework's dev server.

```ts
import { getPlatformProxy } from "@cloudflare/platform-proxy";

const { env, cf, ctx, caches, dispose } = await getPlatformProxy({
	configPath: "./cloudflare.config.ts",
});

await env.MY_KV.put("key", "value");

await dispose();
```

Binding data is persisted to `.cloudflare/state/v3`, which the Cloudflare Vite plugin also uses. The `persistState` option works as in the Vite plugin. Secrets are read from `.dev.vars` or `.env` files, as in the Cloudflare Vite plugin, and remote bindings connect to the real resources on your account unless `remoteBindings` is `false`.

The `assets` binding answers every request with a 404, because the proxy can't see the files your dev server serves. Bindings to the Worker's own Durable Objects, Workflows or entrypoints are left out, because the proxy doesn't run the Worker's code.

This is not yet stable enough for external use — APIs may change without notice.
