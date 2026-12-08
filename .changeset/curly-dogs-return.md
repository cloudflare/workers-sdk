---
"miniflare": patch
---

Support authenticating programmatic requests after redirects return to the local runtime

Allow integrations to authenticate runtime requests at dispatch time without forwarding those credentials to external redirect targets. This lets Wrangler authenticate remote preview callbacks while preserving the caller's metadata and normal application authorization behavior.
