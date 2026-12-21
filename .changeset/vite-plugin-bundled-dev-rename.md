---
"@cloudflare/vite-plugin": patch
---

Serve HTML in `experimental.bundledDev` with Vite 8.4.4 and later

Vite 8.4.4 renamed the bundled dev method the plugin called before serving HTML, so HTML pages from the client build failed with errors such as `Failed to load "/index.html"`. The plugin now calls the new method and falls back to the old one on earlier Vite versions.
