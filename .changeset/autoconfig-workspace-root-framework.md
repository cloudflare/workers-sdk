---
"@cloudflare/autoconfig": patch
---

Keep the detected framework when a pnpm project lists its root as a workspace package

When `pnpm-workspace.yaml` lists the project root itself (`packages: ['.']`), as TanStack Start apps created with pnpm do, `cf` now uses the detected framework's commands instead of falling back to plain Vite.
