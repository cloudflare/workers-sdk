---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` failing when the Worker imports a module that `cloudflare.config.ts` also imports

Files imported by `cloudflare.config.ts` are added to `server.fs.deny` so that they can't be requested over HTTP. Since versions 7.3.2 and 8.0.5, Vite also applies `server.fs` to modules loaded through a custom environment's transport, so a Worker that imported one of these files failed to start with "Failed to load url … Does the file exist?".

The plugin now sets `skipFsCheck` on the transport of its Worker environments, as Vite recommends for transports that are not exposed over the network. Requests for these files over HTTP are still denied.
