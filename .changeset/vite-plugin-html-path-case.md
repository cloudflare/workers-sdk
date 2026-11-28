---
"@cloudflare/vite-plugin": patch
---

Match HTML paths case-sensitively in development

On case-insensitive filesystems, such as the macOS and Windows defaults, `vite dev` could serve `public/page.html` for a request to `/Page`, while `vite preview` and deployed Workers return a miss. The dev server now only serves an HTML file when every segment of the requested path matches the file's name on disk exactly, so development routes HTML the same way as production, including for HTML fetched through the assets binding.
