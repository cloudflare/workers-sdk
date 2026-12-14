---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Ignore other workspace packages when detecting the framework of an application at a workspace root

When an application is itself the root of a workspace, such as a pnpm workspace that lists `.` alongside `packages/*`, framework detection also considered the frameworks found in every other workspace package. Plain packages could then be reported as frameworks they don't use, such as Hydrogen because of the root's `vite.config.ts`, and in CI `cf build` failed with "multiple frameworks were found". Only the root application's own frameworks are now considered.
