---
"@cloudflare/autoconfig": minor
---

Reject OpenNext setup for the cf target before modifying the project

OpenNext builds a Worker but does not produce cf Build Output v1. Report this incompatibility during read-only detection and direct users to Wrangler with OpenNext. Expose `assertCfBuildSupported` for callers to enforce this check before setup or build. Already-configured Next.js projects can opt in with a `cf:build` package script that produces Build Output v1.
