---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing to pre-bundle Worker dependencies that `require()` a package directory with no `index` file

Dependency pre-bundling in Worker environments ignored a package's `main` field, so a dependency calling `require("../..")` to reach its own package root, such as `superagent`, failed with `Could not resolve`. The optimizer now follows the environment's `resolve.mainFields`, with `main` as a fallback, as a Worker build does. An `optimizeDeps` `mainFields` option set in your Vite config, including an empty list, is kept.
