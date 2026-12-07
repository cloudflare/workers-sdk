---
"@cloudflare/vite-plugin": patch
---

Match HTML asset paths case-sensitively in Vite development

On case-insensitive filesystems, `vite dev` could previously serve `public/page.html` for `/Page`, even though the same request does not match a deployed asset. The plugin now checks the case of each path segment for HTML in the project root and public directory, including requests through the assets binding.
