---
"create-cloudflare": patch
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Fix production builds in newly configured Qwik Workers projects

Use `@cloudflare/workers-types` v4 in the C3 Workers template and Qwik autoconfiguration, matching the adapter's dependency range. This prevents Workers types v5 from breaking the TypeScript 5.4 compiler provided by Qwik's starter, including projects created with C3's experimental setup flow.
