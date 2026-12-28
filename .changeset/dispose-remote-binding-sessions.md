---
"@cloudflare/vite-plugin": patch
---

Fix `vite build` never exiting when it prerenders pages with remote bindings

When a framework prerendered pages in a preview server during `vite build` and a binding had `dev: { remote: true }`, the build wrote all of its output but the process kept running until it was killed, because closing the preview server left the connection for the remote bindings open. Closing a preview or dev server now closes that connection too, so the build exits.
