---
"miniflare": minor
---

Add `repo.listRefs()`, overloaded `repo.readTree(opts?)`, and the CORS-enabled `/content/:namespace/:repo/*` HTTP API to the local Artifacts simulator, and align `readTree(hash)` / `readCommit(hash)` object-type handling and error codes with production.
