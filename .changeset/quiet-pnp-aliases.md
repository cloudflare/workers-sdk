---
"wrangler": patch
---

Resolve `alias` targets from the project root under Yarn Plug'n'Play

Under Yarn PnP, Wrangler resolved `alias` targets from its own package instead of the project, so relative targets such as `./src/shim.ts` and packages declared only by the Worker failed to bundle. Alias targets now resolve from the project root with any package manager.
