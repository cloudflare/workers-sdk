---
"@cloudflare/vite-plugin": patch
---

Only clean the Build Output directory when a build starts, not when the Vite config is resolved

The plugin deleted `.cloudflare/output` whenever the Vite config was resolved with the `build` command. Tools that resolve the config without building, such as Vite+ `vp lint`, `vp fmt` and `vp check`, deleted the output of the previous build, and a lint running in parallel with a build in CI could remove the build's output before it was deployed. The directory is now cleaned when the build starts.
