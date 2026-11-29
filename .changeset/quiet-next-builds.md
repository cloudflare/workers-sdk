---
"@cloudflare/autoconfig": patch
---

Reject OpenNext setup for the cf target before modifying the project

OpenNext builds a Worker but does not produce cf Build Output v1. Report this incompatibility during read-only detection and direct users to Wrangler with OpenNext. Already-configured projects can provide an explicit custom build script that produces Build Output v1.
