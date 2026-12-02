---
"@cloudflare/autoconfig": patch
"@cloudflare/codemods": patch
---

Approve esbuild and workerd builds before installing migration dependencies with pnpm

On pnpm 11 and later, `migrateBundler`, which `cf migrate` and the `wrangler-to-cf` codemod use, could fail to install `cf` with `ERR_PNPM_IGNORED_BUILDS` in projects without a framework, because only autoconfig setup approved these builds. It now approves them in the nearest `pnpm-workspace.yaml` before installing, keeps existing build decisions, and writes nothing during dry runs.
