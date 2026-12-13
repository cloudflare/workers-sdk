---
"@cloudflare/vite-plugin": patch
---

Answer non-GET/HEAD requests for public files with 405 in `vite dev`

Vite serves files in its `publicDir` for any request method, so a `POST`, `PUT` or `DELETE` request for one returned `200` with the file's contents in `vite dev`. Deployed Workers and `vite preview` answer these requests with `405 Method Not Allowed`, because static assets are only served for `GET` and `HEAD` requests. These requests are now sent to the Workers in dev as well, so they get the same response as in production. Requests that match a `server.proxy` context are left to Vite as before, and a plugin listed before `cloudflare()` can still handle them first.
