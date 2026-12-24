---
"@cloudflare/workers-auth": patch
---

Detect Cloudflare Access apps that use Managed OAuth

When Managed OAuth is enabled on an Access application, Access answers the Access probe with a `401` and a `WWW-Authenticate` challenge instead of redirecting to `cloudflareaccess.com`, so the domain wasn't recognised as Access-protected and no Access credentials were sent. The probe now recognises that challenge, so remote bindings use the Access service token or `cloudflared` sign-in, or report the missing service token credentials, instead of failing with `WebSocket connection failed.`
