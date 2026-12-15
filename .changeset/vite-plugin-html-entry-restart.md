---
"@cloudflare/vite-plugin": patch
---

Stop restarting the dev server when the client's `index.html` changes

With Vite 8.2 or later, editing `index.html` restarted the dev server while Vite was reloading the page, and page loads during the restart could hang.

Editing `index.html` now only reloads the page.

A Worker that imports `index.html` still restarts the dev server when it changes.
