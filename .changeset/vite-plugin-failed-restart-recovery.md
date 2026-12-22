---
"@cloudflare/vite-plugin": patch
---

Serve a repaired Worker after a dev server restart fails

If the Worker threw when a restart loaded it, Vite logged `server restart failed` and kept the previous server, but the Worker runtime stayed connected to the server that failed. Fixing the Worker then had no effect, and requests kept returning the old error until the config was saved again. The previous server now reconnects the Worker runtime when a restart fails, so changes to the Worker apply again.
