---
"create-cloudflare": patch
"wrangler": patch
---

Honor the dashboard import request in `wrangler init --from-dash <worker> -y`

Create Cloudflare now downloads the named Worker instead of scaffolding a Hello World project. If Cloudflare returns no Worker script, Wrangler explains that dashboard import does not support static assets and exits with an error.
