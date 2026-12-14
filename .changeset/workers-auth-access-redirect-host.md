---
"@cloudflare/workers-auth": patch
"wrangler": patch
"@cloudflare/vite-plugin": patch
"@cloudflare/vitest-plugin": patch
"@cloudflare/test-server": patch
---

Only treat a 302 to an `https://<team>.cloudflareaccess.com` URL as a Cloudflare Access redirect

Cloudflare Access detection checked whether the redirect's `Location` header merely contained `cloudflareaccess.com`, so lookalike hosts such as `team.cloudflareaccess.com.example.test`, or unrelated URLs mentioning the Access domain in their path or query string, were mistaken for Access. The `Location` is now parsed and its hostname must be a Cloudflare Access team domain served over HTTPS.
