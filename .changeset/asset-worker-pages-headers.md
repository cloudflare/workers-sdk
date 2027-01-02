---
"@cloudflare/workers-shared": minor
---

Send the default headers of Pages from the asset Worker's `pages` mode

Responses get the CORS, `Referrer-Policy` and `X-Content-Type-Options` headers that Pages sets, which custom headers can replace. Assets always have a content type, with a charset for text. 404s are sent with `Cache-Control: no-store`, and preview deployments with `X-Robots-Tag: noindex`.
