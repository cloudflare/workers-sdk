---
"@cloudflare/vite-plugin": patch
---

Reject non-GET and non-HEAD requests for public files in `vite dev`

Vite serves the `public` directory itself, whatever the request method, so a `POST`, `PUT`, `DELETE` or `PATCH` request for a public file was answered with `200` and the file's body. Those requests now reach the Workers, where the asset worker's own method check answers `405`, matching `vite preview` and a deployed Worker. This holds wherever the Workers serve the path: with a Vite `base`, set the matching `assets.basePath` so that they do. The dev `ASSETS` binding reports public files for those methods too, so a Worker forwarding such a request to it gets the same `405`.
