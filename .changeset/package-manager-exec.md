---
"@cloudflare/workers-utils": minor
---

Add `exec` to `PackageManager` for running a program installed in the project

Unlike `pnpm <name>`, the `exec` command (such as `pnpm exec`) doesn't run a `package.json` script of the same name instead of the program. Yarn's stays `yarn`, because Yarn 1's `yarn exec` can't start installed programs on Windows.
