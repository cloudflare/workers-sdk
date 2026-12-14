---
"@cloudflare/deploy-helpers": minor
---

Require `mainModuleName` in `WorkerBuildResult` so deploys and version uploads keep a nested entry path

`deploy()` and `versionsUpload()` named the entry module after its file, so an entry at `assets/index.js` was uploaded as `index.js` and its relative imports resolved from the wrong directory. Callers now pass the entry's upload name, relative to the same root as `modules`, and deploys, version uploads and Preview uploads all use it as given.
