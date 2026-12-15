---
"@cloudflare/platform-proxy": minor
---

Add `getPlatformProxy()` for accessing bindings from Node.js

It requires a `cloudflare.config.ts` instead of a Wrangler configuration file.

```ts
import { getPlatformProxy } from "@cloudflare/platform-proxy";

// Reads `cloudflare.config.ts` in the current directory
const { env, dispose } = await getPlatformProxy();

await env.MY_KV.put("key", "value");

// Stops the local runtime once you're done
await dispose();
```
