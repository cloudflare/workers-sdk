---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` with Vite 8 when a pre-bundled Worker dependency calls `require()` on an excluded package

A pre-bundled CommonJS dependency that called `require()` on a package listed in a Worker environment's `optimizeDeps.exclude` failed with "Calling `require` for … in an environment that doesn't expose the `require` function". These calls are now converted to imports, so they work as they did with Vite 7.

This covers excludes set in `environments.<name>.optimizeDeps.exclude` in the Vite config or added by plugins whose `config` hook runs before this plugin's.

An excluded package is now loaded and evaluated when the dependency that requires it loads, even if the `require()` call is inside `try`/`catch` or never runs, so an excluded package that is CommonJS, not installed, or throws when evaluated now makes `vite dev` fail. This only affects `vite dev` with Vite 8.
