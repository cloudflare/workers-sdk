---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` with Vite 8 when a pre-bundled Worker dependency calls `require()` on an excluded package

A pre-bundled CommonJS dependency that called `require()` on a package listed in a Worker environment's `optimizeDeps.exclude` failed with "Calling `require` for … in an environment that doesn't expose the `require` function". These calls are now converted to imports, so they work as they did with Vite 7.

This covers excludes set in `environments.<name>.optimizeDeps.exclude` in the Vite config or added by plugins whose `config` hook runs before this plugin's. Package names are matched exactly, so a subpath such as `pkg/sub` is converted only if `pkg/sub` is itself listed in `exclude`.

An excluded package is now loaded and evaluated when the dependency that requires it loads, even if the `require()` call is inside `try`/`catch` or never runs, so an excluded package that is CommonJS, not installed, or throws when evaluated now makes `vite dev` fail. For both `import` and `require()` of an excluded package, this conversion can bypass an optimizer plugin in `optimizeDeps.rolldownOptions.plugins` that would resolve it to a different module; the bare import is then resolved by Vite as usual in the Worker. This only affects `vite dev` with Vite 8.
