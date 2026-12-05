---
"@cloudflare/vite-plugin": patch
---

Clean the Build Output when a build starts, not when the Vite config resolves

The plugin deleted `.cloudflare/output` while resolving the config whenever the command was `build`. Tools that only resolve the config with the `build` command, such as `vp lint` and `vp check`, therefore deleted the output of an earlier build. The Build Output is now cleaned at the start of the build itself.
