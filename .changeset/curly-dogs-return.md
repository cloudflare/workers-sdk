---
"miniflare": minor
---

Support authenticating programmatic requests after redirects return to the local runtime

Allow integrations to authenticate runtime requests at dispatch time without forwarding those credentials to external redirect targets. This lets Wrangler authenticate remote preview callbacks while preserving the caller's metadata and normal application authorization behavior.

WebSocket redirects strip application Authorization and Cookie headers when crossing between the local runtime and an external origin, including same-host HTTP-to-HTTPS redirects that leave the simulated Worker.
