---
"@cloudflare/vite-plugin": minor
---

Add local development support for `/cdn-cgi/image/` URL transformations

Enable `images.url_transformations` in the Wrangler configuration to transform images locally, including files served by Vite from `public/` and through a parent server in middleware mode. Local transforms use the low-fidelity Sharp mock: resize, rotate, format conversion and a small set of options. Requests return 404 when transformations are disabled and 403 for disallowed origins, instead of reaching the Worker.

Same-host image sources are checked against `allowed_origins` using the hostname of the first configured route. Projects without a route continue to allow local sources.
