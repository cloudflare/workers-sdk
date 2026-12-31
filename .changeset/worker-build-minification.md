---
"@cloudflare/vite-plugin": patch
---

Minify Worker builds by default

Worker environments now opt into Vite's default JavaScript minifier to reduce script size, while preserving function and class names. Set `build.minify: false` globally or on a Worker environment to opt out.
