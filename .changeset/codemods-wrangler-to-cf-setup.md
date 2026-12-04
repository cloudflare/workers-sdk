---
"@cloudflare/codemods": minor
---

Set up the project the same way `cf migrate` does in the `wrangler-to-cf` codemod

The codemod now runs cf's project setup, which migrates the Wrangler config in the same pass, instead of only converting the config and installing packages. Like `cf migrate` without a terminal, it also sets up the project's framework, adds the cf scripts its `package.json` is missing, names uncommitted Git changes in a warning instead of refusing to run, and, when the framework doesn't need a particular bundler, uses Vite only if the project declares `@cloudflare/vite-plugin`, and Wrangler otherwise. `migrateWranglerToCf` no longer accepts `force` or `outputDir`.
