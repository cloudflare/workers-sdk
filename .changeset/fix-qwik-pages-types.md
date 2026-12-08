---
"create-cloudflare": patch
---

Fix production builds in newly created Qwik Pages projects

Constrain `@cloudflare/workers-types` to v4, matching Qwik's Workers adapter and Wrangler 3's peer dependency. This prevents newer type definitions from breaking the TypeScript 5.4 compiler provided by Qwik's starter.
