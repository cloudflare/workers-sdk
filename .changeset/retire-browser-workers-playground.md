---
"@cloudflare/playground-preview-worker": minor
---

Replace the browser-based Workers Playground with a landing page for the Cloudflare CLI

The landing page explains how to create and run a Worker locally, deploy it to a temporary account, and share feedback about the retired Playground. It also includes a copyable prompt for coding agents. The existing Playground Worker serves the landing page directly and returns HTTP 410 from the old upload, session, and preview endpoints.
